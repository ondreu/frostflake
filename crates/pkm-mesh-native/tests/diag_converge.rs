//! Diagnostic (temporary): three running devices, all-to-all dials on a
//! 1 s interval, large deltas on each. Reproduces the run-mode session
//! deaths seen in the loopback churn harness (sessions EOF mid-transfer,
//! never complete in settle) while one-shot serve/sync sessions complete
//! fine. The 2-device version converged in 8 s with zero failures.

use std::{
    fs,
    net::TcpListener,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::{
    service::{LanSettings, MeshService},
    state::MeshState,
};
use pkm_vault_fs::Vault;

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn settings(listen: String, peers: Vec<String>) -> LanSettings {
    LanSettings {
        listen,
        peers,
        discover: None,
        announce: None,
        interval: 1,
    }
}

#[test]
fn three_running_devices_converge_large_deltas() {
    let root = RecoveryKit::generate().root_key("pass");
    let state_dirs: Vec<_> = (0..3).map(|_| tempfile::tempdir().unwrap()).collect();
    let vault_dirs: Vec<_> = (0..3).map(|_| tempfile::tempdir().unwrap()).collect();
    let ports: Vec<u16> = (0..3).map(|_| free_port()).collect();
    let addrs: Vec<String> = ports.iter().map(|p| format!("127.0.0.1:{p}")).collect();

    let mut first = MeshState::create_first(state_dirs[0].path(), &root, "A").unwrap();
    let mut devices = vec![first];
    for (i, name) in ["B", "C"].iter().enumerate() {
        let mut d = MeshState::create_joining(
            state_dirs[i + 1].path(),
            devices[0].device.roster.create_op().clone(),
        )
        .unwrap();
        devices[0]
            .device
            .approve(d.device.member_key(), name)
            .unwrap();
        devices[0].flush().unwrap();
        d.flush().unwrap();
        connect(&mut devices[0].device, &mut d.device, None).unwrap();
        d.flush().unwrap();
        devices[0].flush().unwrap();
        devices.push(d);
    }
    first = devices.remove(0);
    devices.insert(0, first);
    for i in 0..3 {
        for j in i + 1..3 {
            let (l, r) = devices.split_at_mut(j);
            connect(&mut l[i].device, &mut r[0].device, None).unwrap();
        }
    }
    for d in &mut devices {
        d.flush().unwrap();
    }
    // Deltas on every device.
    for (di, vd) in vault_dirs.iter().enumerate() {
        for i in 0..25 {
            let bytes: Vec<u8> = (0..1024 * 1024).map(|j| ((j + di) % 251) as u8).collect();
            fs::write(vd.path().join(format!("d{di}-att{i:02}.bin")), &bytes).unwrap();
        }
        for i in 0..15 {
            fs::write(
                vd.path().join(format!("d{di}-note{i:02}.md")),
                format!("note {di} {i}\n").repeat(200),
            )
            .unwrap();
        }
        fs::write(
            vd.path().join(format!("shared{di}.md")),
            format!("from {di}\n"),
        )
        .unwrap();
    }

    let logs: Vec<Arc<Mutex<Vec<String>>>> =
        (0..3).map(|_| Arc::new(Mutex::new(Vec::new()))).collect();
    let mut services = Vec::new();
    for i in 0..3 {
        let log = Arc::clone(&logs[i]);
        let peers: Vec<String> = addrs
            .iter()
            .enumerate()
            .filter(|(j, _)| *j != i)
            .map(|(_, a)| a.clone())
            .collect();
        let svc = MeshService::start(
            devices.remove(0),
            Vault::open(vault_dirs[i].path()).unwrap(),
            settings(addrs[i].clone(), peers),
            Box::new(move |m| log.lock().unwrap().push(m.to_owned())),
        )
        .unwrap();
        services.push(svc);
    }
    for svc in &services {
        svc.spawn();
    }

    let started = Instant::now();
    let converged = loop {
        let mut ok = true;
        'outer: for di in 0..3 {
            for i in 0..25 {
                let want =
                    fs::read(vault_dirs[di].path().join(format!("d{di}-att{i:02}.bin"))).unwrap();
                for vd in &vault_dirs {
                    match fs::read(vd.path().join(format!("d{di}-att{i:02}.bin"))) {
                        Ok(bytes) if bytes == want => {}
                        _ => {
                            ok = false;
                            break 'outer;
                        }
                    }
                }
            }
        }
        if ok && started.elapsed() > Duration::from_secs(2) {
            break true;
        }
        if started.elapsed() > Duration::from_secs(120) {
            break false;
        }
        thread::sleep(Duration::from_millis(250));
    };
    for (i, log) in logs.iter().enumerate() {
        let guard = log.lock().unwrap();
        let synced = guard
            .iter()
            .filter(|l| l.starts_with("synced with"))
            .count();
        let failed = guard
            .iter()
            .filter(|l| l.contains("session failed"))
            .count();
        eprintln!("device {i}: synced={synced} failed={failed}");
        eprintln!(
            "device {i} tail: {:?}",
            guard.iter().rev().take(10).cloned().collect::<Vec<_>>()
        );
    }
    for svc in &services {
        svc.stop();
    }
    assert!(
        converged,
        "three-device large deltas did not converge via running rounds"
    );
}
