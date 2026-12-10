//! A device's saved bytes: read back after a restart, after a crash that
//! tore the last write, and after damage at rest (`pkm_mesh::store`).

use std::sync::Arc;

use pkm_mesh::{ConnectError, Device, OpenError, RecoveryKit, SyncError, connect, meet};

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

fn vault(count: usize) -> Vec<Device> {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, "Device 0");
    let mut devices = Vec::new();
    for index in 1..count {
        let mut device = Device::joining(first.roster.create_op().clone()).unwrap();
        first
            .approve(device.member_key(), &format!("Device {index}"))
            .unwrap();
        connect(&mut first, &mut device, None).unwrap();
        devices.push(device);
    }
    devices.insert(0, first);
    for index in 1..count {
        pair(&mut devices, 0, index).unwrap();
    }
    devices
}

fn pair(devices: &mut [Device], i: usize, j: usize) -> Result<(), ConnectError> {
    let (low, high) = (i.min(j), i.max(j));
    let (left, right) = devices.split_at_mut(high);
    connect(&mut left[low], &mut right[0], None)
}

fn write(device: &mut Device, path: &str, text: &str) {
    device.replica.write(path, Some(text.as_bytes().to_vec()));
}

fn reopen(device: &Device, bytes: &[u8]) -> Device {
    Device::open(Arc::clone(&device.key), bytes).unwrap().0
}

#[test]
fn a_device_reads_back_what_it_saved() {
    let mut devices = vault(3);
    write(&mut devices[1], "Plan.md", "one\n");
    write(&mut devices[2], "Ideas.md", "two\n");
    let removed = devices[2].member_key();
    devices[0].remove(removed).unwrap();
    pair(&mut devices, 0, 1).unwrap();
    devices[1].sync();
    let again = reopen(&devices[1], devices[1].bytes());
    assert_eq!(again.replica.view(), devices[1].replica.view());
    assert_eq!(again.replica.frontier(), devices[1].replica.frontier());
    assert_eq!(again.roster.members(), devices[1].roster.members());
    // It keeps writing in the same log.
    assert_eq!(again.replica.author(), devices[1].replica.author());
}

#[test]
fn bytes_that_are_not_a_vault_are_refused() {
    let devices = vault(1);
    let key = Arc::clone(&devices[0].key);
    assert_eq!(
        Device::open(key.clone(), b"").err(),
        Some(OpenError::NoVault)
    );
    assert_eq!(
        Device::open(key, b"not a record at all").err(),
        Some(OpenError::NoVault)
    );
}

/// Devices write and meet in random orders, and crash: either between
/// connections (unsaved edits are lost) or in the middle of saving (the
/// last write is torn at a random byte). They never fork, and they end
/// with the same files.
#[test]
fn crashes_at_random_points_never_fork_and_devices_converge() {
    let seeds: u64 = std::env::var("PKM_MESH_SEEDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(40);
    for seed in 1..=seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut devices = vault(3);
        for step in 0..80 {
            let device = rng.below(devices.len());
            match rng.below(6) {
                0 | 1 => {
                    let path = ["Plan.md", "Daily.md", "Notes/Idea.md"][rng.below(3)];
                    write(&mut devices[device], path, &format!("{seed} {step}\n"));
                }
                2 => {
                    // Crash between connections: unsaved edits are lost.
                    let bytes = devices[device].bytes().to_vec();
                    devices[device] = reopen(&devices[device], &bytes);
                }
                3 => {
                    // Crash while saving: the new bytes are torn anywhere.
                    let before = devices[device].bytes().len();
                    devices[device].sync();
                    let after = devices[device].bytes().len();
                    let cut = before + rng.below(after - before + 1);
                    let bytes = devices[device].bytes()[..cut].to_vec();
                    devices[device] = reopen(&devices[device], &bytes);
                }
                _ => {
                    let other = rng.below(devices.len());
                    if other != device {
                        let limit = (rng.below(3) == 0).then(|| rng.below(6));
                        let (low, high) = (device.min(other), device.max(other));
                        let (left, right) = devices.split_at_mut(high);
                        connect(&mut left[low], &mut right[0], limit)
                            .unwrap_or_else(|error| panic!("seed {seed} step {step}: {error:?}"));
                    }
                }
            }
        }
        for _ in 0..3 {
            for i in 0..devices.len() {
                for j in i + 1..devices.len() {
                    pair(&mut devices, i, j).unwrap();
                }
            }
        }
        let first = devices[0].replica.view();
        for device in &devices[1..] {
            assert_eq!(device.replica.view(), first, "seed {seed}");
        }
    }
}

/// Why a device saves before anything leaves it: one that sent an entry it
/// had not saved, then crashed, writes a different entry at the same place
/// in its log, and every peer refuses the fork.
#[test]
fn sending_unsaved_entries_then_crashing_forks_the_log() {
    let mut devices = vault(2);
    devices[0].sync();
    let saved = devices[0].bytes().to_vec();
    write(&mut devices[0], "Plan.md", "sent but never saved\n");
    // Bypass `connect`, which would save first.
    let (left, right) = devices.split_at_mut(1);
    meet(&mut left[0].replica, &mut right[0].replica, None).unwrap();
    devices[0] = reopen(&devices[0], &saved);
    write(&mut devices[0], "Plan.md", "written after the crash\n");
    let error = pair(&mut devices, 0, 1).unwrap_err();
    assert!(
        matches!(error, ConnectError::Sync(SyncError::Fork { .. })),
        "{error:?}"
    );
}

/// Damage at rest (a flipped byte): the readable prefix is kept, the device
/// starts a new incarnation because peers may hold what it lost, and it
/// gets the rest back from them without a fork.
#[test]
fn damaged_bytes_keep_the_prefix_and_start_a_new_incarnation() {
    let mut devices = vault(2);
    write(&mut devices[0], "Plan.md", "one\n");
    pair(&mut devices, 0, 1).unwrap();
    write(&mut devices[0], "Plan.md", "one\ntwo\n");
    pair(&mut devices, 0, 1).unwrap();
    let mut bytes = devices[0].bytes().to_vec();
    let middle = bytes.len() - 40;
    bytes[middle] ^= 0xff;
    let (again, kept) = Device::open(Arc::clone(&devices[0].key), &bytes).unwrap();
    assert!(kept < bytes.len());
    assert_eq!(again.bytes().len(), kept);
    assert_ne!(again.replica.author(), devices[0].replica.author());
    devices[0] = again;
    write(&mut devices[0], "Plan.md", "one\ntwo\nthree\n");
    pair(&mut devices, 0, 1).unwrap();
    assert_eq!(devices[0].replica.view(), devices[1].replica.view());
    assert_eq!(devices[1].replica.view()["Plan.md"], b"one\ntwo\nthree\n");
}
