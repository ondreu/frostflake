//! A device's private state folder on disk: restart, crash cut-off,
//! permissions, and the secret staying out of the records.

use std::fs;

use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::state::{MeshState, StateError};
use pkm_vault_fs::Vault;

fn root() -> pkm_mesh::RootKey {
    RecoveryKit::generate().root_key("pass")
}

#[test]
fn a_device_restarts_from_its_state_folder() {
    let state = tempfile::tempdir().unwrap();
    let vault_dir = tempfile::tempdir().unwrap();
    fs::write(vault_dir.path().join("Plan.md"), "one\n").unwrap();
    let vault = Vault::open(vault_dir.path()).unwrap();
    let mut device = MeshState::create_first(state.path(), &root(), "Desktop").unwrap();
    device.reconcile(&vault).unwrap();
    let view = device.device.replica.view();
    let frontier = device.device.replica.frontier();
    drop(device);

    let mut again = MeshState::open(state.path()).unwrap();
    assert_eq!(again.device.replica.view(), view);
    assert_eq!(again.device.replica.frontier(), frontier);
    // The folder still agrees: nothing new is recorded.
    let report = again.reconcile(&vault).unwrap();
    assert!(
        report.taken.is_empty() && report.written.is_empty(),
        "{report:?}"
    );
    assert_eq!(again.device.replica.frontier(), frontier);
    // A second device cannot be created in the same folder.
    assert!(matches!(
        MeshState::create_first(state.path(), &root(), "Again"),
        Err(StateError::Exists)
    ));
}

#[test]
fn a_record_torn_by_a_crash_is_cut_off_when_opening() {
    let state = tempfile::tempdir().unwrap();
    let vault_dir = tempfile::tempdir().unwrap();
    fs::write(vault_dir.path().join("Plan.md"), "one\n").unwrap();
    let vault = Vault::open(vault_dir.path()).unwrap();
    let mut device = MeshState::create_first(state.path(), &root(), "Desktop").unwrap();
    device.reconcile(&vault).unwrap();
    drop(device);
    let log = state.path().join("mesh.log");
    let whole = fs::read(&log).unwrap();
    // Half of a new record, as a crash in the middle of a write leaves it.
    let mut torn = whole.clone();
    torn.extend(&whole[whole.len() - 30..whole.len() - 10]);
    fs::write(&log, &torn).unwrap();
    let again = MeshState::open(state.path()).unwrap();
    assert_eq!(fs::read(&log).unwrap(), whole);
    assert!(again.device.replica.view().contains_key("Plan.md"));
}

#[cfg(unix)]
#[test]
fn the_state_folder_and_key_are_private_and_the_secret_stays_out_of_the_log() {
    use std::os::unix::fs::PermissionsExt;
    let state = tempfile::tempdir().unwrap();
    let device = MeshState::create_first(state.path(), &root(), "Desktop").unwrap();
    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(state.path()), 0o700);
    assert_eq!(mode(&state.path().join("device.key")), 0o600);
    let secret = device.device.key.secret();
    let log = fs::read(state.path().join("mesh.log")).unwrap();
    assert!(!log.windows(32).any(|window| window == secret));
}

#[test]
fn two_devices_sync_restart_and_keep_syncing() {
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut a = MeshState::create_first(state_a.path(), &root(), "Desktop").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    fs::write(vault_a.path().join("Plan.md"), "from a\n").unwrap();
    let (open_a, open_b) = (
        Vault::open(vault_a.path()).unwrap(),
        Vault::open(vault_b.path()).unwrap(),
    );
    a.reconcile(&open_a).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    b.reconcile(&open_b).unwrap();
    assert_eq!(
        fs::read(vault_b.path().join("Plan.md")).unwrap(),
        b"from a\n"
    );

    // Both restart, then an edit on b reaches a.
    drop((a, b));
    let mut a = MeshState::open(state_a.path()).unwrap();
    let mut b = MeshState::open(state_b.path()).unwrap();
    fs::write(vault_b.path().join("Plan.md"), "from a\nand b\n").unwrap();
    b.reconcile(&open_b).unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    a.reconcile(&open_a).unwrap();
    assert_eq!(
        fs::read(vault_a.path().join("Plan.md")).unwrap(),
        b"from a\nand b\n"
    );
}
