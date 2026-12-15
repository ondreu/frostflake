//! Read-only detection of OS-level encryption at rest.
//!
//! Nothing here writes to a disk, changes a mount, or runs a helper binary.
//! Linux detection reads `/proc/self/mountinfo` and `/sys/block/dm-*/dm/uuid`
//! plus `dev`; the pure analyzer takes those facts as arguments so it can be
//! tested against synthetic fixtures. A result is a claim about the block
//! device or filesystem that holds the vault, never about a logged-in machine.

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// The answer shown to the user and returned by hosts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AtRestState {
    /// A dm-crypt/LUKS device or fscrypt is behind the vault's mount.
    Encrypted,
    /// The mount has a visible backing device with no encryption layer.
    NotEncrypted,
    /// The platform or mount hides the backing device; do not guess.
    Unknown,
}

/// A state with the machine-readable method and the reason in plain words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AtRestStatus {
    pub state: AtRestState,
    pub method: String,
    pub reason: String,
}

impl AtRestStatus {
    fn new(state: AtRestState, method: &str, reason: impl Into<String>) -> Self {
        Self {
            state,
            method: method.into(),
            reason: reason.into(),
        }
    }
}

/// A device-mapper device read from sysfs. The kernel reports `dm/name` as
/// the mapper name (which is what mountinfo's source shows) and `dev` as
/// `major:minor`; btrfs subvolume mounts can carry a virtual `0:` device
/// number, so the mapper name is the reliable fallback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DmDevice {
    pub name: String,
    pub id: String,
    pub uuid: String,
}

/// One parsed line of `/proc/self/mountinfo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mount {
    pub major_minor: String,
    pub mount_point: String,
    pub fstype: String,
    pub source: String,
    pub super_options: String,
}

/// Decode the four escapes mountinfo uses in path fields.
fn unescape(field: &str) -> String {
    if !field.contains('\\') {
        return field.to_string();
    }
    field
        .replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

/// Parse mountinfo lines. Malformed or optional fields are skipped, never
/// guessed: a line without the `-` separator is not a mount we can judge.
pub fn parse_mountinfo(text: &str) -> Vec<Mount> {
    let mut mounts = Vec::new();
    for line in text.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let Some(separator) = fields.iter().position(|field| *field == "-") else {
            continue;
        };
        if separator < 5 || fields.len() < separator + 4 {
            continue;
        }
        mounts.push(Mount {
            major_minor: fields[2].to_string(),
            mount_point: unescape(fields[4]),
            fstype: fields[separator + 1].to_string(),
            source: unescape(fields[separator + 2]),
            super_options: fields[separator + 3].to_string(),
        });
    }
    mounts
}

fn is_within(path: &str, mount_point: &str) -> bool {
    if path == mount_point {
        return true;
    }
    if mount_point == "/" {
        return path.starts_with('/');
    }
    path.starts_with(mount_point) && path.as_bytes().get(mount_point.len()) == Some(&b'/')
}

/// The most specific mount containing `path` (longest mount point wins).
pub fn choose_mount<'a>(mounts: &'a [Mount], path: &str) -> Option<&'a Mount> {
    let path = if path.len() > 1 {
        path.trim_end_matches('/')
    } else {
        path
    };
    mounts
        .iter()
        .filter(|mount| is_within(path, &mount.mount_point))
        .max_by_key(|mount| mount.mount_point.len())
}

/// Classify one mount. `dm` holds `(major:minor, dm UUID)` pairs read from
/// sysfs; the UUID decides whether the backing device is dm-crypt.
pub fn analyze(mount: &Mount, dm: &[DmDevice], target: &str) -> AtRestStatus {
    let options: Vec<&str> = mount.super_options.split(',').collect();
    if options
        .iter()
        .any(|option| *option == "fscrypt" || option.starts_with("fscrypt="))
    {
        return AtRestStatus::new(
            AtRestState::Encrypted,
            "fscrypt",
            format!(
                "File names and contents on this {} mount are protected by fscrypt. \
                 Frostflake does not inspect per-directory keys.",
                mount.fstype
            ),
        );
    }
    if mount.fstype == "overlay" {
        return AtRestStatus::new(
            AtRestState::Unknown,
            "overlay",
            "This path is on an overlay; the backing filesystem is not visible, so \
             encryption cannot be determined.",
        );
    }
    if mount.fstype == "tmpfs" || mount.fstype == "ramfs" {
        return AtRestStatus::new(
            AtRestState::NotEncrypted,
            "virtual",
            "This path is on a temporary filesystem held in memory; no disk \
             encryption applies to it.",
        );
    }
    if mount.fstype.starts_with("fuse")
        || matches!(
            mount.fstype.as_str(),
            "nfs" | "nfs4" | "cifs" | "smb3" | "9p" | "sshfs"
        )
    {
        return AtRestStatus::new(
            AtRestState::Unknown,
            "remote",
            format!(
                "This path is on a {} mount; the storage behind it is not visible, \
                 so encryption cannot be determined.",
                mount.fstype
            ),
        );
    }
    let source_name = mount.source.rsplit('/').next().unwrap_or(&mount.source);
    let backing = dm
        .iter()
        .find(|device| device.id == mount.major_minor || device.name == source_name);
    if let Some(device) = backing
        && (device.uuid.starts_with("CRYPT-LUKS") || device.uuid.starts_with("CRYPT-PLAIN"))
    {
        let kind = if device.uuid.starts_with("CRYPT-LUKS") {
            "LUKS"
        } else {
            "dm-crypt"
        };
        return AtRestStatus::new(
            AtRestState::Encrypted,
            "luks",
            format!(
                "The {target} path is on a {} filesystem backed by a {kind} \
                     device-mapper volume ({}).",
                mount.fstype, device.uuid
            ),
        );
    }
    if mount.major_minor.starts_with("0:") {
        return AtRestStatus::new(
            AtRestState::Unknown,
            "virtual",
            format!(
                "This {} mount has no backing block device, so encryption cannot \
                 be determined.",
                mount.fstype
            ),
        );
    }
    AtRestStatus::new(
        AtRestState::NotEncrypted,
        "plain_filesystem",
        format!(
            "The {target} path is on {} ({}) with no dm-crypt device behind this \
             mount. Its files are plain on that disk.",
            mount.fstype, mount.major_minor
        ),
    )
}

/// Classify a path from mountinfo text and known dm UUIDs.
pub fn analyze_path(mountinfo: &str, path: &str, dm: &[DmDevice]) -> AtRestStatus {
    let mounts = parse_mountinfo(mountinfo);
    match choose_mount(&mounts, path) {
        Some(mount) => analyze(mount, dm, path),
        None => AtRestStatus::new(
            AtRestState::Unknown,
            "no_mount",
            format!("No mount in the table contains {path}."),
        ),
    }
}

/// Read the facts a Linux desktop needs. Both reads are read-only; no helper
/// binary, elevated permission or device change is involved.
pub fn read_linux(path: &Path) -> AtRestStatus {
    let target = fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned();
    let Ok(mountinfo) = fs::read_to_string("/proc/self/mountinfo") else {
        return AtRestStatus::new(
            AtRestState::Unknown,
            "mountinfo_unreadable",
            "The kernel mount table could not be read, so encryption cannot be determined.",
        );
    };
    let mut dm = Vec::new();
    if let Ok(entries) = fs::read_dir("/sys/block") {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if !name.starts_with("dm-") {
                continue;
            }
            let dir = entry.path();
            let uuid = fs::read_to_string(dir.join("dm/uuid")).unwrap_or_default();
            let name = fs::read_to_string(dir.join("dm/name")).unwrap_or_default();
            let id = fs::read_to_string(dir.join("dev")).unwrap_or_default();
            let (uuid, name, id) = (
                uuid.trim().to_string(),
                name.trim().to_string(),
                id.trim().to_string(),
            );
            if !uuid.is_empty() && !id.is_empty() {
                dm.push(DmDevice { name, id, uuid });
            }
        }
    }
    analyze_path(&mountinfo, &target, &dm)
}

/// Android file-based encryption is on by default; the vault lives in app
/// storage. This is a platform fact, not a measurement of the device.
pub fn android() -> AtRestStatus {
    AtRestStatus::new(
        AtRestState::Encrypted,
        "android_fbe",
        "Android file-based encryption is on by default; this vault is in the app's own storage.",
    )
}

/// A browser cannot see the disk or the OS account behind its profile.
pub fn web() -> AtRestStatus {
    AtRestStatus::new(
        AtRestState::Unknown,
        "web_browser_profile",
        "A browser cannot inspect the disk behind its profile. Anyone who can log in \
         to this OS account can open the browser profile and its stored vault.",
    )
}

/// Windows and macOS get no measurement in this step; never claim either way.
pub fn unknown_platform(platform: &str) -> AtRestStatus {
    AtRestStatus::new(
        AtRestState::Unknown,
        "unsupported_platform",
        format!("Encryption at rest cannot be detected on {platform} in this step."),
    )
}
