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

/// `member` runs `pair` (approving with `answer` typed on its terminal, or
/// `--yes` when `None`); the new device runs `join` with the code `typed`
/// returns from the shown one. Returns both outputs.
fn pair(
    member: (&str, &str),
    joiner: (&str, &str),
    answer: Option<&str>,
    typed: impl FnOnce(&str) -> String,
) -> (Result<String, String>, Result<String, String>) {
    // A port that is free now, to see that the pairing is where it was asked.
    let asked = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .to_string();
    let mut command = Command::new(BIN);
    command.args([
        "pair",
        "--state",
        member.0,
        "--vault",
        member.1,
        "--listen",
        &asked,
        "--allow-write",
    ]);
    if answer.is_none() {
        command.arg("--yes");
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if let Some(answer) = answer {
        std::io::Write::write_all(child.stdin.as_mut().unwrap(), answer.as_bytes()).unwrap();
    }
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut code = String::new();
    let address = loop {
        let line = lines.next().expect("pair prints its address").unwrap();
        if let Some(shown) = line.strip_prefix("pairing code: ") {
            code = shown.to_owned();
        }
        if let Some(address) = line.strip_prefix("listening on ") {
            break address.to_owned();
        }
    };
    assert_eq!(address, asked);
    let mut join = Command::new(BIN)
        .args([
            "join",
            "--state",
            joiner.0,
            "--vault",
            joiner.1,
            "--peer",
            &address,
            "--name",
            "Laptop",
            "--allow-write",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let answers = format!("{}\ny\n", typed(&code));
    std::io::Write::write_all(&mut join.stdin.take().unwrap(), answers.as_bytes()).unwrap();
    let joined = join.wait_with_output().unwrap();
    // A wrong code leaves the window open for the right one: close it here.
    if String::from_utf8_lossy(&joined.stderr).contains("WrongCode") {
        child.kill().unwrap();
    }
    let mut member_out = String::new();
    for line in lines {
        member_out.push_str(&line.unwrap());
        member_out.push('\n');
    }
    let status = child.wait().unwrap();
    let mut member_err = String::new();
    std::io::Read::read_to_string(&mut child.stderr.take().unwrap(), &mut member_err).unwrap();
    let member = if status.success() {
        Ok(member_out)
    } else {
        Err(member_err)
    };
    let joiner = if joined.status.success() {
        Ok(String::from_utf8(joined.stdout).unwrap())
    } else {
        Err(String::from_utf8(joined.stderr).unwrap())
    };
    (member, joiner)
}

fn create(state: &tempfile::TempDir, kit: &Path) {
    run(&[
        "create",
        "--state",
        path(state),
        "--name",
        "Desktop",
        "--kit-file",
        kit.to_str().unwrap(),
    ]);
}

/// The new device's key, as `join` prints it.
fn joined_key(output: &str) -> String {
    output
        .lines()
        .find_map(|line| line.strip_prefix("joined; this device is "))
        .expect("join prints the device key")
        .to_owned()
}

/// Whether `condition` holds within ten seconds.
fn eventually(condition: impl Fn() -> bool) -> bool {
    let started = std::time::Instant::now();
    while started.elapsed().as_secs() < 10 {
        if condition() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    condition()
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
    // A note with bytes that must survive exactly.
    let note = "\u{feff}# Plan\r\nfirst line\r\nno final newline";
    fs::write(vault_a.path().join("Plan.md"), note).unwrap();
    // Pairing with the code, approved on the member's terminal, brings the
    // vault along in the same connection.
    let (member, joiner) = pair(
        (path(&state_a), path(&vault_a)),
        (path(&state_b), path(&vault_b)),
        Some("y\n"),
        str::to_owned,
    );
    let member = member.unwrap();
    assert!(member.contains("approve device \"Laptop\""), "{member}");
    let key_b = joined_key(&joiner.unwrap());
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

    // The device map's data on A: itself, and the laptop removed, with
    // the sessions they completed.
    let devices = run(&["devices", "--state", path(&state_a)]);
    let laptop = devices
        .lines()
        .find(|line| line.contains("\"Laptop\""))
        .unwrap_or_else(|| panic!("{devices}"));
    assert!(laptop.contains("(removed)"), "{devices}");
    assert!(laptop.contains("over Lan, 2 sessions"), "{devices}");
    assert!(devices.contains("\"Desktop\" (this device)"), "{devices}");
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
    let (member, joiner) = pair(
        (path(&state_a), path(&vault_a)),
        (path(&state_b), path(&vault_b)),
        None,
        str::to_owned,
    );
    member.unwrap();
    joiner.unwrap();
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
    // A writes what it received after the session, a moment after B
    // reports it.
    assert!(eventually(
        || read(vault_a.path(), "Ideas.md").as_deref() == Some(b"from b\n")
    ));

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

#[test]
fn a_wrong_code_or_a_refusal_leaves_the_new_device_outside() {
    let (state_a, vault_a) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let kit = tempfile::tempdir().unwrap();
    create(&state_a, &kit.path().join("kit"));
    fs::write(vault_a.path().join("Plan.md"), "private\n").unwrap();
    // A wrong code: both sides fail, nothing is asked or written.
    let (state_b, vault_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (member, joiner) = pair(
        (path(&state_a), path(&vault_a)),
        (path(&state_b), path(&vault_b)),
        Some("y\n"),
        |_| pkm_pairing::Code::random().text(),
    );
    assert!(member.is_err(), "nobody was asked: {member:?}");
    assert!(
        joiner
            .as_ref()
            .is_err_and(|error| error.contains("WrongCode")),
        "{joiner:?}"
    );
    assert!(!state_b.path().join("device.key").exists());
    assert_eq!(read(vault_b.path(), "Plan.md"), None);
    // The right code, refused on the member's terminal.
    let (member, joiner) = pair(
        (path(&state_a), path(&vault_a)),
        (path(&state_b), path(&vault_b)),
        Some("n\n"),
        str::to_owned,
    );
    assert!(
        member
            .as_ref()
            .is_err_and(|error| error.contains("Declined")),
        "{member:?}"
    );
    assert!(
        joiner
            .as_ref()
            .is_err_and(|error| error.contains("Declined")),
        "{joiner:?}"
    );
    assert!(!state_b.path().join("device.key").exists());
    assert_eq!(read(vault_b.path(), "Plan.md"), None);
}

#[test]
fn running_devices_find_each_other_on_the_local_network() {
    let (state_a, state_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (vault_a, vault_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let kit = tempfile::tempdir().unwrap();
    create(&state_a, &kit.path().join("kit"));
    let (member, joiner) = pair(
        (path(&state_a), path(&vault_a)),
        (path(&state_b), path(&vault_b)),
        None,
        str::to_owned,
    );
    member.unwrap();
    joiner.unwrap();
    fs::write(vault_a.path().join("Plan.md"), "from a\n").unwrap();

    // Neither is told the other's address: both broadcast on the loopback
    // network's broadcast address and listen on the same UDP port.
    let port = (40_000 + std::process::id() % 20_000).to_string();
    let announce = format!("127.255.255.255:{port}");
    let discover = [
        "--discover",
        &port,
        "--announce",
        &announce,
        "--interval",
        "1",
    ];
    let (mut a, _, _a_lines) = start(path(&state_a), path(&vault_a), &discover);
    let (mut b, _, b_lines) = start(path(&state_b), path(&vault_b), &discover);
    // Both connect to each other every round, often at the same moment:
    // that must not stall them (it once did, until a 60-second timeout).
    let started = std::time::Instant::now();
    let mut seen = Vec::new();
    for line in b_lines {
        seen.push(line);
        if read(vault_b.path(), "Plan.md").as_deref() == Some(b"from a\n")
            || started.elapsed().as_secs() > 15
        {
            break;
        }
    }
    let _ = (a.kill(), b.kill(), a.wait(), b.wait());
    assert_eq!(
        read(vault_b.path(), "Plan.md").as_deref(),
        Some(&b"from a\n"[..]),
        "{seen:#?}"
    );
    assert!(
        seen.iter().any(|line| line.starts_with("discovered ")),
        "{seen:#?}"
    );
}
