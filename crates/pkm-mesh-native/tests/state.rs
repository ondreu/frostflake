//! A device's private state folder on disk: restart, crash cut-off,
//! permissions, and the secret staying out of the records.

use std::fs;

use pkm_mesh::{MembershipError, RecoveryKit, connect};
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
    // While one process has the device open, no other may open it (two
    // would append to the same log) or create one in its folder.
    assert!(matches!(
        MeshState::open(state.path()),
        Err(StateError::Busy)
    ));
    assert!(matches!(
        MeshState::create_first(state.path(), &root(), "Again"),
        Err(StateError::Busy)
    ));
    drop(again);
    MeshState::open(state.path()).unwrap();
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

#[test]
fn the_device_map_lists_this_device_members_and_removed_ones_with_their_contacts() {
    use pkm_mesh::session::Outcome;
    use pkm_mesh_native::{
        contacts::{self, FILE, Via},
        state::DeviceStatus,
    };
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut a = MeshState::create_first(state_a.path(), &root(), "Desktop").unwrap();
    let b = MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    let laptop = b.device.member_key();
    a.device.approve(laptop, "Laptop").unwrap();
    a.flush().unwrap();
    let outcome = Outcome {
        peer: laptop,
        received: 3,
        sent: 1,
    };
    a.record_contact(laptop, Via::Lan, &outcome).unwrap();
    a.record_contact(laptop, Via::Internet, &outcome).unwrap();
    let devices = a.devices();
    assert_eq!(devices.len(), 2);
    let me = devices
        .iter()
        .find(|d| d.key == a.device.member_key())
        .unwrap();
    assert_eq!(me.status, DeviceStatus::ThisDevice);
    assert_eq!(me.name, "Desktop");
    let other = devices.iter().find(|d| d.key == laptop).unwrap();
    assert_eq!(other.status, DeviceStatus::Member);
    assert_eq!(other.added_by, Some(a.device.member_key()));
    let contact = other.contact.clone().unwrap();
    assert_eq!(
        (
            contact.sessions,
            contact.received,
            contact.sent,
            contact.via
        ),
        (2, 6, 2, Via::Internet)
    );

    // Removed (stolen): still on the map, in grey, with its history; and
    // all of it survives a restart.
    a.device.remove(laptop).unwrap();
    a.flush().unwrap();
    drop(a);
    let a = MeshState::open(state_a.path()).unwrap();
    let other = a.devices().into_iter().find(|d| d.key == laptop).unwrap();
    assert_eq!(other.status, DeviceStatus::Removed);
    assert_eq!(other.name, "Laptop");
    assert_eq!(other.contact.unwrap().sessions, 2);

    // A torn or edited contacts file loses only the broken lines.
    let path = state_a.path().join(FILE);
    let mut text = fs::read_to_string(&path).unwrap();
    text.push_str("not a line\nabc 1 2 3 4 lan\n");
    fs::write(&path, &text).unwrap();
    assert_eq!(contacts::load(state_a.path()).0.len(), 1);
}

#[test]
fn the_map_names_who_added_each_device_and_which_are_active() {
    use pkm_mesh_native::{
        contacts::{Contact, Via},
        map::device_map,
        service::{LastRound, MeshStatus},
        state::{DeviceStatus, DeviceView},
    };
    let dirs: Vec<_> = (0..4).map(|_| tempfile::tempdir().unwrap()).collect();
    let first = MeshState::create_first(dirs[0].path(), &root(), "Desktop").unwrap();
    let key = |index: usize| {
        MeshState::create_joining(dirs[index].path(), first.device.roster.create_op().clone())
            .unwrap()
            .device
            .member_key()
    };
    let (me, laptop, phone, stolen) = (first.device.member_key(), key(1), key(2), key(3));
    let contact = |last, via| Contact {
        last,
        via,
        sessions: 4,
        received: 1,
        sent: 1,
    };
    let view = |key, name: &str, status, added_by, contact| DeviceView {
        key,
        name: name.into(),
        status,
        added_by,
        contact,
        quiet: 0,
    };
    let now = 10_000;
    let status = MeshStatus {
        as_of: now,
        device: me,
        listening: "127.0.0.1:1".parse().unwrap(),
        devices: vec![
            view(
                stolen,
                "Old phone",
                DeviceStatus::Removed,
                None,
                Some(contact(10, Via::Lan)),
            ),
            view(
                phone,
                "phone",
                DeviceStatus::Member,
                Some(laptop),
                Some(contact(now - 3_600, Via::Relay)),
            ),
            view(
                laptop,
                "Laptop",
                DeviceStatus::Member,
                Some(me),
                Some(contact(now - 50, Via::Lan)),
            ),
            view(me, "Desktop", DeviceStatus::ThisDevice, None, None),
        ],
        discovered: Vec::new(),
        last_round: Some(LastRound {
            at: now - 5,
            result: Ok((0, 0, 0)),
        }),
        next_round_at: Some(now + 25),
        recent_writes: Vec::new(),
        writes: 0,
        removal_unsaved: false,
        guests: vec![],
        links: vec![],
        pending_conflicts: Vec::new(),
    };
    let map = device_map(&status, now, 30);
    assert_eq!(map.state, "running");
    type Row<'a> = (&'a str, &'a str, Option<&'a str>, Option<&'a str>, bool);
    let rows: Vec<Row> = map
        .devices
        .iter()
        .map(|d| {
            (
                d.name.as_str(),
                d.status,
                d.added_by.as_deref(),
                d.via,
                d.active,
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            ("Desktop", "this", None, None, false),
            ("Laptop", "member", Some("Desktop"), Some("lan"), true),
            ("phone", "member", Some("Laptop"), Some("relay"), false),
            ("Old phone", "removed", None, Some("lan"), false),
        ]
    );
    assert_eq!(map.devices[1].fingerprint, laptop.hex()[..16]);
    // What removing each device offers to take along: the laptop brought in
    // the phone; nothing is offered for this device or a removed one.
    assert_eq!(map.devices[1].added, [phone.hex()[..16].to_owned()]);
    assert!([0, 2, 3].iter().all(|at| map.devices[*at].added.is_empty()));
    assert!(!map.this_removed);
    // Seen from the laptop, the desktop's additions stop at the laptop:
    // neither it nor the phone it brought in is offered.
    let mut from_laptop = status.clone();
    from_laptop.device = laptop;
    for view in &mut from_laptop.devices {
        view.status = match view.key {
            key if key == laptop => DeviceStatus::ThisDevice,
            key if key == stolen => DeviceStatus::Removed,
            _ => DeviceStatus::Member,
        };
    }
    let seen = device_map(&from_laptop, now, 30);
    let desktop = seen.devices.iter().find(|d| d.name == "Desktop").unwrap();
    assert_eq!((desktop.status, desktop.added.len()), ("member", 0));
    // Nothing that locates a device: no address, no full key.
    let json = serde_json::to_string(&map).unwrap();
    assert!(
        !json.contains("127.0.0.1") && !json.contains(&laptop.hex()),
        "{json}"
    );
    // A failed round is an error; a laptop 61 s ago with 20 s rounds is not active.
    let failed = MeshStatus {
        last_round: Some(LastRound {
            at: now,
            result: Err("disk".into()),
        }),
        ..status
    };
    let map = device_map(&failed, now + 11, 20);
    assert_eq!(map.state, "error");
    assert!(!map.devices[1].active);
}

/// B3 decision 2, state layer: a device removed by a member learns of
/// its removal through a refused session and the device map then shows
/// itself as removed (never as "this device" or a member), and its
/// membership actions are refused. Uses on-disk state so the persisted
/// roster and the map status survive a restart.
#[test]
fn a_removed_device_shows_itself_as_removed_after_a_refused_session() {
    use pkm_mesh::connect;
    use pkm_mesh_native::state::DeviceStatus;

    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut a = MeshState::create_first(state_a.path(), &root(), "alpha").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    let (alpha, beta) = (a.device.member_key(), b.device.member_key());
    a.device.approve(beta, "beta").unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();

    // Alpha removes beta; the next session is refused, but the removal
    // reaches beta through it.
    a.device.remove(beta).unwrap();
    a.flush().unwrap();
    assert!(connect(&mut a.device, &mut b.device, None).is_err());
    b.flush().unwrap();
    assert!(!b.device.roster.is_member(&beta));

    // After a restart beta's own map shows itself as removed, and it
    // cannot remove alpha back.
    drop(b);
    let b = MeshState::open(state_b.path()).unwrap();
    let me = b
        .devices()
        .into_iter()
        .find(|d| d.key == beta)
        .expect("beta is named in its own map");
    assert_eq!(me.status, DeviceStatus::RemovedSelf);
    let mut b = b;
    assert_eq!(
        b.device.remove(alpha),
        Err(MembershipError::NotAMember(beta))
    );
    assert_eq!(
        b.device.remove_stolen(alpha),
        Err(MembershipError::NotAMember(beta))
    );
}

/// Stress-hunt support (mesh stress hunt, 2026-12-12): the churn harness
/// must be able to force compaction on a tight budget and to read a
/// device's status after the churn, without new CLI commands. The budget
/// comes from `PKM_MESH_LOG_BUDGET_BYTES` (0 keeps the default); the
/// inspection is a read-only open that never takes the state lock, so it
/// works while the device process is stopped (or even running).
#[test]
fn log_budget_reads_the_env_override() {
    use pkm_mesh_native::state::{DEFAULT_LOG_BUDGET, log_budget, log_budget_from};
    assert_eq!(DEFAULT_LOG_BUDGET, 32 * 1024 * 1024);
    assert_eq!(log_budget_from(None), DEFAULT_LOG_BUDGET);
    assert_eq!(log_budget_from(Some("0")), DEFAULT_LOG_BUDGET);
    assert_eq!(log_budget_from(Some("1048576")), 1024 * 1024);
    assert_eq!(log_budget_from(Some("not-a-number")), DEFAULT_LOG_BUDGET);
    // The env var itself resolves (unset in the test process).
    let _ = log_budget();
}

/// A flush past a tight budget compacts immediately: the smoke test the
/// churn scenarios rely on to force frequent compaction.
#[test]
fn a_flush_past_a_tight_budget_compacts_the_log() {
    // Edition 2024 makes env mutation unsafe (other threads may read
    // the environment concurrently); one scoped unsafe block, restored
    // before any assertion, is the accepted shape for this knob.
    let dir = tempfile::tempdir().unwrap();
    let vault_dir = tempfile::tempdir().unwrap();
    unsafe { std::env::set_var("PKM_MESH_LOG_BUDGET_BYTES", "4096") };
    let vault = Vault::open(vault_dir.path()).unwrap();
    let mut state = MeshState::create_first(dir.path(), &root(), "alpha").unwrap();
    // ~100 KiB of same-file history: generations of a 1 KiB note.
    for step in 0..100 {
        fs::write(
            vault_dir.path().join("note.md"),
            format!("step {step} {}\n", "x".repeat(1024)),
        )
        .unwrap();
        state.reconcile(&vault).unwrap();
    }
    state.flush().unwrap();
    let on_disk = fs::read(dir.path().join("mesh.log")).unwrap().len();
    unsafe { std::env::remove_var("PKM_MESH_LOG_BUDGET_BYTES") };
    assert!(
        on_disk < 100 * 1024,
        "log did not compact under a tight budget: {on_disk} bytes"
    );
    // And it still opens cleanly with the same view.
    drop(state);
    let again = MeshState::open(dir.path()).unwrap();
    assert!(again.device.replica.view().contains_key("note.md"));
}

/// Read-only status inspection: works while the device is open elsewhere
/// (the owner lock does not block it) and after it closed, and reports
/// pending conflicts plus a complete version listing.
#[test]
fn status_can_be_read_while_the_device_is_open_elsewhere() {
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut a = MeshState::create_first(state_a.path(), &root(), "alpha").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    let beta = b.device.member_key();
    a.device.approve(beta, "beta").unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.device
        .replica
        .write("note.md", Some(b"base line\nsecond\n".to_vec()));
    b.device
        .replica
        .write("note.md", Some(b"base line\nsecond\n".to_vec()));
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.device
        .replica
        .write("note.md", Some(b"alpha edits\nsecond\n".to_vec()));
    b.device
        .replica
        .write("note.md", Some(b"beta edits\nsecond\n".to_vec()));
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    // While `a` is still open (owner lock held), the read-only open works.
    let status = pkm_mesh_native::state::status(state_a.path()).unwrap();
    assert!(
        status.pending.iter().any(|p| p.path == "note.md"),
        "pending conflict not reported: {:?}",
        status.pending
    );
    let versions = status
        .versions
        .iter()
        .find(|(path, _)| path == "note.md")
        .map(|(_, list)| list.len())
        .unwrap_or(0);
    assert!(
        versions >= 3,
        "note.md history incomplete: {versions} versions"
    );
    assert!(status.resident_bytes > 0);
}
