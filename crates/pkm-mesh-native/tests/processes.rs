//! Two `pkm-mesh` processes syncing two synthetic vaults over TCP with
//! Noise on localhost.

use std::{
    fs,
    io::{BufRead, BufReader},
    path::Path,
    process::{Command, Stdio},
};

const BIN: &str = env!("CARGO_BIN_EXE_pkm-mesh");

fn run(args: &[&str]) -> String {
    let output = Command::new(BIN).args(args).output().unwrap();
    assert!(
        output.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

fn path(dir: &tempfile::TempDir) -> &str {
    dir.path().to_str().unwrap()
}

/// `server` serves once; `client` syncs to it. Returns both outputs.
fn sync(
    server: (&str, &str),
    client: (&str, &str),
) -> (Result<String, String>, Result<String, String>) {
    let mut child = Command::new(BIN)
        .args([
            "serve",
            "--state",
            server.0,
            "--vault",
            server.1,
            "--listen",
            "127.0.0.1:0",
            "--allow-write",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut server_out = String::new();
    let address = loop {
        let line = lines.next().expect("server prints its address").unwrap();
        server_out.push_str(&line);
        server_out.push('\n');
        if let Some(address) = line.strip_prefix("listening on ") {
            break address.to_owned();
        }
    };
    let client_out = Command::new(BIN)
        .args([
            "sync",
            "--state",
            client.0,
            "--vault",
            client.1,
            "--peer",
            &address,
            "--allow-write",
        ])
        .output()
        .unwrap();
    for line in lines {
        server_out.push_str(&line.unwrap());
        server_out.push('\n');
    }
    let status = child.wait().unwrap();
    let mut server_err = String::new();
    std::io::Read::read_to_string(&mut child.stderr.take().unwrap(), &mut server_err).unwrap();
    let server = if status.success() {
        Ok(server_out)
    } else {
        Err(server_err)
    };
    let client = if client_out.status.success() {
        Ok(String::from_utf8(client_out.stdout).unwrap())
    } else {
        Err(String::from_utf8(client_out.stderr).unwrap())
    };
    (server, client)
}

fn read(vault: &Path, name: &str) -> Option<Vec<u8>> {
    fs::read(vault.join(name)).ok()
}

#[test]
fn two_processes_pair_sync_and_a_removed_device_gets_nothing_new() {
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let kit = tempfile::tempdir().unwrap();
    let kit_file = kit.path().join("kit.txt");
    run(&[
        "create",
        "--state",
        path(&state_a),
        "--name",
        "Desktop",
        "--kit-file",
        kit_file.to_str().unwrap(),
    ]);
    assert_eq!(
        fs::read_to_string(&kit_file)
            .unwrap()
            .split_whitespace()
            .count(),
        24
    );
    let invite = run(&["invite", "--state", path(&state_a)]);
    let key_b = run(&["join", "--state", path(&state_b), "--invite", invite.trim()]);
    run(&[
        "approve",
        "--state",
        path(&state_a),
        "--device",
        key_b.trim(),
        "--name",
        "Laptop",
    ]);

    // A note with bytes that must survive exactly.
    let note = "\u{feff}# Plan\r\nfirst line\r\nno final newline";
    fs::write(vault_a.path().join("Plan.md"), note).unwrap();
    let (server, client) = sync(
        (path(&state_a), path(&vault_a)),
        (path(&state_b), path(&vault_b)),
    );
    server.unwrap();
    client.unwrap();
    assert_eq!(read(vault_b.path(), "Plan.md").unwrap(), note.as_bytes());

    // Edits on both sides, the other way round.
    fs::write(
        vault_a.path().join("Plan.md"),
        note.replace("first line", "FIRST line"),
    )
    .unwrap();
    fs::write(
        vault_b.path().join("Plan.md"),
        note.replace("no final", "still no final"),
    )
    .unwrap();
    fs::create_dir(vault_b.path().join("Ideas")).unwrap();
    fs::write(vault_b.path().join("Ideas/Seed.md"), "seed\n").unwrap();
    let (server, client) = sync(
        (path(&state_b), path(&vault_b)),
        (path(&state_a), path(&vault_a)),
    );
    server.unwrap();
    client.unwrap();
    let merged = note
        .replace("first line", "FIRST line")
        .replace("no final", "still no final");
    assert_eq!(read(vault_a.path(), "Plan.md").unwrap(), merged.as_bytes());
    assert_eq!(read(vault_b.path(), "Plan.md").unwrap(), merged.as_bytes());
    assert_eq!(read(vault_a.path(), "Ideas/Seed.md").unwrap(), b"seed\n");

    // A removes B (stolen); A's next note never reaches B.
    run(&[
        "remove",
        "--state",
        path(&state_a),
        "--device",
        key_b.trim(),
    ]);
    fs::write(vault_a.path().join("Secret.md"), "after the removal\n").unwrap();
    let (server, client) = sync(
        (path(&state_a), path(&vault_a)),
        (path(&state_b), path(&vault_b)),
    );
    assert!(server.is_err() && client.is_err(), "{server:?} {client:?}");
    assert_eq!(read(vault_b.path(), "Secret.md"), None);
}

#[test]
fn syncing_without_allow_write_is_refused() {
    let (state, vault) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let kit = tempfile::tempdir().unwrap();
    run(&[
        "create",
        "--state",
        path(&state),
        "--name",
        "Desktop",
        "--kit-file",
        kit.path().join("kit").to_str().unwrap(),
    ]);
    let output = Command::new(BIN)
        .args([
            "sync",
            "--state",
            path(&state),
            "--vault",
            path(&vault),
            "--peer",
            "127.0.0.1:9",
        ])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("--allow-write"));
}

/// Starts `pkm-mesh run` and returns it with its address.
fn start(
    state: &str,
    vault: &str,
    extra: &[&str],
) -> (
    std::process::Child,
    String,
    impl Iterator<Item = String> + use<>,
) {
    let mut child = Command::new(BIN)
        .args([
            "run",
            "--state",
            state,
            "--vault",
            vault,
            "--listen",
            "127.0.0.1:0",
            "--allow-write",
        ])
        .args(extra)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap())
        .lines()
        .map(Result::unwrap);
    let address = lines
        .find_map(|line| line.strip_prefix("listening on ").map(str::to_owned))
        .expect("run prints its address");
    (child, address, lines)
}

#[test]
fn two_running_devices_pass_an_edit_made_while_they_run() {
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let kit = tempfile::tempdir().unwrap();
    run(&[
        "create",
        "--state",
        path(&state_a),
        "--name",
        "Desktop",
        "--kit-file",
        kit.path().join("kit").to_str().unwrap(),
    ]);
    let invite = run(&["invite", "--state", path(&state_a)]);
    let key_b = run(&["join", "--state", path(&state_b), "--invite", invite.trim()]);
    run(&[
        "approve",
        "--state",
        path(&state_a),
        "--device",
        key_b.trim(),
        "--name",
        "Laptop",
    ]);
    fs::write(vault_a.path().join("Plan.md"), "from a\n").unwrap();
    fs::write(vault_b.path().join("Ideas.md"), "from b\n").unwrap();

    // A only listens; B connects to A every second.
    let (mut a, address, _a_lines) = start(
        path(&state_a),
        path(&vault_a),
        &["--interval", "1", "--rounds", "30"],
    );
    let (mut b, _, mut b_lines) = start(
        path(&state_b),
        path(&vault_b),
        &["--peers", &address, "--interval", "1", "--rounds", "30"],
    );
    assert!(b_lines.any(|line| line.starts_with("synced with ")));
    assert_eq!(read(vault_b.path(), "Plan.md").unwrap(), b"from a\n");
    assert_eq!(read(vault_a.path(), "Ideas.md").unwrap(), b"from b\n");

    // An edit on A while both run reaches B on a later round.
    fs::write(vault_a.path().join("Plan.md"), "from a, edited\n").unwrap();
    let arrived = b_lines
        .take_while(|_| read(vault_b.path(), "Plan.md").unwrap() != b"from a, edited\n")
        .count();
    let _ = (a.kill(), b.kill(), a.wait(), b.wait());
    assert_eq!(
        read(vault_b.path(), "Plan.md").unwrap(),
        b"from a, edited\n",
        "after {arrived} lines"
    );
}
