//! An agent writing through `pkm-mcp` while the mesh writes the same
//! vault, as `pkm-mcp --mesh` runs them: the agent's vault and the mesh's
//! replica view of it, one revision-checked write path. Neither side's
//! write replaces the other's unseen.

use std::{fs, path::Path, sync::Arc};

use pkm_core::Revision;
use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::{
    service::{LanSettings, MeshService},
    state::MeshState,
};
use pkm_vault_fs::{BatchRequest, FileAuditLog, Vault, VaultError, read_audit_log};
use serde_json::json;
use tempfile::TempDir;

struct Pair {
    _dirs: Vec<TempDir>,
    /// This device's vault folder, where the agent writes.
    here: std::path::PathBuf,
    /// The other device's vault folder.
    there: std::path::PathBuf,
    audit: std::path::PathBuf,
    agent: Vault,
    mesh: Arc<MeshService>,
    other: Arc<MeshService>,
}

fn settings(peers: Vec<String>) -> LanSettings {
    LanSettings {
        listen: "127.0.0.1:0".into(),
        peers,
        discover: None,
        announce: None,
        interval: 1,
    }
}

/// Two paired devices with `Plan.md` on both; this one runs with an
/// agent's vault (batches and audit on) and the mesh on a view of it.
fn pair() -> Pair {
    let dirs: Vec<TempDir> = (0..6).map(|_| tempfile::tempdir().unwrap()).collect();
    let [state_a, state_b, vault_a, vault_b, batches, logs] = [0, 1, 2, 3, 4, 5].map(|i| &dirs[i]);
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(state_a.path(), &root, "Desktop").unwrap();
    let mut b =
        MeshState::create_joining(state_b.path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    fs::write(vault_a.path().join("Plan.md"), "budget: 10\n").unwrap();
    a.reconcile(&Vault::open(vault_a.path()).unwrap()).unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    let vault_b_handle = Vault::open(vault_b.path()).unwrap();
    b.reconcile(&vault_b_handle).unwrap();
    assert_eq!(
        fs::read(vault_b.path().join("Plan.md")).unwrap(),
        b"budget: 10\n"
    );

    let audit = logs.path().join("audit.jsonl");
    let log = Arc::new(FileAuditLog::open(&audit, vault_a.path()).unwrap());
    let mut agent =
        Vault::open_session(vault_a.path().into(), Some(batches.path().into()), None).unwrap();
    agent.set_audit(log.clone(), "agent", "vault");
    let mut replica = agent.view().unwrap();
    replica.set_scopes(None, None).unwrap();
    replica.set_audit(log, "mesh", "vault");
    let mesh = MeshService::start(a, replica, settings(Vec::new()), Box::new(|_| {})).unwrap();
    let other = MeshService::start(
        b,
        vault_b_handle,
        settings(vec![mesh.listening().to_string()]),
        Box::new(|_| {}),
    )
    .unwrap();
    Pair {
        here: vault_a.path().into(),
        there: vault_b.path().into(),
        audit,
        agent,
        mesh,
        other,
        _dirs: dirs,
    }
}

fn read(root: &Path, path: &str) -> String {
    String::from_utf8(fs::read(root.join(path)).unwrap()).unwrap()
}

/// Waits until this device has written what the other sent (its side of
/// the session ends after the other's).
fn eventually(mut done: impl FnMut() -> bool) {
    let started = std::time::Instant::now();
    while !done() {
        assert!(started.elapsed().as_secs() < 10, "timed out");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

#[test]
fn a_mesh_write_first_makes_the_agents_stale_edit_a_conflict() {
    let pair = pair();
    let seen = pair.agent.read_note("Plan.md").unwrap().revision();
    fs::write(pair.there.join("Plan.md"), "budget: 15\n").unwrap();
    pair.other.run(Some(1));
    eventually(|| read(&pair.here, "Plan.md") == "budget: 15\n");

    // The agent edits from what it read: refused, and the mesh's version
    // stays.
    let result = pair.agent.edit_note("Plan.md", seen, 8..10, "12");
    assert!(
        matches!(
            result,
            Err(VaultError::Edit(pkm_core::EditError::StaleRevision { .. }))
        ),
        "{result:?}"
    );
    assert_eq!(read(&pair.here, "Plan.md"), "budget: 15\n");

    // The mesh's write is in the audit log as the mesh's, not the agent's.
    let records = read_audit_log(&pair.audit).unwrap();
    assert!(
        records
            .iter()
            .any(|record| record.client == "mesh" && record.path == "Plan.md"),
        "{records:?}"
    );
    assert!(records.iter().all(|record| record.client != "agent"));
}

#[test]
fn an_agent_write_first_goes_out_in_the_next_session() {
    let pair = pair();
    let seen = pair.agent.read_note("Plan.md").unwrap().revision();
    pair.agent.edit_note("Plan.md", seen, 8..10, "12").unwrap();
    // The other device dials in: this side takes the folder's edits in
    // before the session, so the agent's write goes out in it.
    pair.other.run(Some(1));
    eventually(|| read(&pair.there, "Plan.md") == "budget: 12\n");
    assert_eq!(read(&pair.here, "Plan.md"), "budget: 12\n");
    let status = pair.other.status();
    assert!(
        status
            .recent_writes
            .iter()
            .any(|(_, path)| path == "Plan.md")
    );
}

#[test]
fn a_batch_planned_before_a_mesh_write_applies_only_what_is_still_current() {
    let pair = pair();
    let seen = pair.agent.read_note("Plan.md").unwrap().revision();
    // A remote edit lands between the agent's read and its batch.
    fs::write(pair.there.join("Plan.md"), "budget: 15\n").unwrap();
    pair.other.run(Some(1));
    eventually(|| read(&pair.here, "Plan.md") == "budget: 15\n");

    let request: BatchRequest = serde_json::from_value(json!({
        "batch_id": "review",
        "items": [
            {"item_id": "budget", "path": "Plan.md",
             "operation": {"kind": "edit", "expected_revision": seen.to_string(),
                           "start_byte": 8, "end_byte": 10, "replacement": "12"}},
            {"item_id": "log", "path": "Log.md",
             "operation": {"kind": "create", "source": "# Log\n"}}
        ]
    }))
    .unwrap();
    let result = serde_json::to_value(pair.agent.apply_batch(request).unwrap()).unwrap();
    assert_eq!(result["items"][0]["status"], "rejected", "{result}");
    assert_eq!(
        result["items"][0]["current_revision"],
        Revision::of(b"budget: 15\n").to_string(),
        "{result}"
    );
    assert_eq!(result["items"][1]["status"], "applied", "{result}");
    assert_eq!(read(&pair.here, "Plan.md"), "budget: 15\n");

    // The next session carries the new note, and the remote edit stands
    // on both devices.
    pair.other.run(Some(1));
    eventually(|| pair.there.join("Log.md").exists());
    assert_eq!(read(&pair.there, "Log.md"), "# Log\n");
    assert_eq!(read(&pair.there, "Plan.md"), "budget: 15\n");
    assert_eq!(read(&pair.here, "Plan.md"), "budget: 15\n");
    let _ = &pair.mesh;
}
