//! Synthetic fixtures for the read-only at-rest detector. No real disk or
//! mount is touched: mountinfo lines and dm UUID pairs are supplied here.

use pkm_core::at_rest::{
    AtRestState, DmDevice, analyze_path, android, parse_mountinfo, unknown_platform, web,
};

const LUKS_EXT4: &str =
    "30 1 252:0 / /var/home rw,relatime shared:117 - ext4 /dev/mapper/luks-abc rw,seclabel\n";
const PLAIN_EXT4: &str = "31 1 259:1 / /srv rw,relatime - ext4 /dev/nvme1n1p1 rw,seclabel\n";
const DM_BTRFS: &str = "74 53 0:38 / /var rw,relatime - btrfs /dev/mapper/luks-abc rw,subvolid=258,subvol=/var\n\
78 74 0:38 /home /var/home rw,relatime - btrfs /dev/mapper/luks-abc rw,subvolid=257,subvol=/home\n";
const OVERLAY: &str = "53 1 0:43 / / ro,relatime - overlay composefs ro,lowerdir+=/run/ostree/.private/cfsroot-lower\n";
const TMPFS: &str = "64 53 0:53 / /tmp rw,nosuid - tmpfs tmpfs rw,size=16G\n";
const FSCRYPT: &str = "32 1 259:2 / /home rw,relatime - ext4 /dev/nvme0n1p3 rw,fscrypt\n";

fn dm_luks() -> Vec<DmDevice> {
    vec![DmDevice {
        name: "luks-abc".into(),
        id: "252:0".into(),
        uuid: "CRYPT-LUKS2-abc-luks-abc".into(),
    }]
}

fn dm_btrfs() -> Vec<DmDevice> {
    let mut device = dm_luks();
    device[0].id = "0:38".into(); // btrfs subvolumes can carry a virtual devno
    device
}

#[test]
fn luks_ext4_vault_is_encrypted() {
    let status = analyze_path(LUKS_EXT4, "/var/home/ondreu/vault/Note.md", &dm_luks());
    assert_eq!(status.state, AtRestState::Encrypted);
    assert!(status.method.contains("luks"), "{status:?}");
    assert!(status.reason.to_lowercase().contains("luks"), "{status:?}");
}

#[test]
fn plain_ext4_vault_is_not_encrypted() {
    let status = analyze_path(PLAIN_EXT4, "/srv/vault/Note.md", &[]);
    assert_eq!(status.state, AtRestState::NotEncrypted);
    assert!(status.reason.contains("ext4"), "{status:?}");
}

#[test]
fn btrfs_on_dm_crypt_is_encrypted() {
    let status = analyze_path(DM_BTRFS, "/var/home/ondreu/vault/Note.md", &dm_btrfs());
    assert_eq!(status.state, AtRestState::Encrypted);
    assert!(status.method.contains("luks"), "{status:?}");
}

#[test]
fn overlay_reports_unknown() {
    let status = analyze_path(OVERLAY, "/etc/hostname", &[]);
    assert_eq!(status.state, AtRestState::Unknown);
    assert!(
        status.reason.to_lowercase().contains("overlay"),
        "{status:?}"
    );
}

#[test]
fn tmpfs_reports_not_encrypted() {
    let status = analyze_path(TMPFS, "/tmp/vault/Note.md", &[]);
    assert_eq!(status.state, AtRestState::NotEncrypted);
    assert!(
        status.reason.to_lowercase().contains("temporary"),
        "{status:?}"
    );
}

#[test]
fn fscrypt_mount_is_encrypted() {
    let status = analyze_path(FSCRYPT, "/home/ondreu/vault/Note.md", &[]);
    assert_eq!(status.state, AtRestState::Encrypted);
    assert!(status.method.contains("fscrypt"), "{status:?}");
}

#[test]
fn longest_mount_point_wins() {
    let status = analyze_path(
        &format!("{OVERLAY}{DM_BTRFS}"),
        "/var/home/ondreu/vault/Note.md",
        &dm_btrfs(),
    );
    assert_eq!(status.state, AtRestState::Encrypted);
}

#[test]
fn mountinfo_escapes_are_decoded() {
    let line = "40 1 252:0 / /var/home/ondreu/My\\040Vault rw - ext4 /dev/mapper/luks-abc rw\n";
    let mounts = parse_mountinfo(line);
    assert_eq!(mounts.len(), 1);
    assert_eq!(mounts[0].mount_point, "/var/home/ondreu/My Vault");
}

#[test]
fn unbacked_platforms_say_what_they_are() {
    assert_eq!(android().state, AtRestState::Encrypted);
    assert_eq!(web().state, AtRestState::Unknown);
    assert_eq!(unknown_platform("windows").state, AtRestState::Unknown);
    assert!(
        web().reason.to_lowercase().contains("browser"),
        "{:?}",
        web()
    );
}
