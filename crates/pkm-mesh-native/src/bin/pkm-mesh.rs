//! `pkm-mesh`: serverless sync between two devices on a LAN, for synthetic
//! vaults until the prototype exists.
//!
//!   pkm-mesh create  --state DIR --name NAME --kit-file FILE
//!   pkm-mesh pair    --state DIR --vault DIR --listen ADDR --allow-write [--yes]
//!                    (prints a six-digit code, asks before approving)
//!   pkm-mesh join    --state DIR --vault DIR --peer ADDR --code CODE
//!                    --name NAME --allow-write
//!   pkm-mesh approve --state DIR --device KEY --name NAME
//!   pkm-mesh remove  --state DIR --device KEY     (and what it admitted)
//!   pkm-mesh serve   --state DIR --vault DIR --listen ADDR --allow-write
//!   pkm-mesh sync    --state DIR --vault DIR --peer ADDR --allow-write
//!   pkm-mesh run     --state DIR --vault DIR --listen ADDR [--peers A,B]
//!                    [--interval SECONDS] [--rounds N] [--discover PORT
//!                    [--announce ADDR]] --allow-write
//!
//! `pair` and `join` bring a new device in: the member device shows a
//! code, the new device's user types it, the member device's user approves
//! the named device, and both sync over the same connection. A wrong code
//! ends the pairing; the next one needs a new code. `--yes` approves
//! without asking, for tests. `approve` adds a device by its key instead.
//!
//! `serve` reconciles the vault, accepts one peer, syncs, and reconciles
//! again; `sync` does the same as the connecting side. `run` keeps going:
//! it accepts peers at any time and, every interval, reconciles the vault
//! and syncs with each listed peer (`--rounds` stops it, for tests). With
//! `--discover`, it also broadcasts on that UDP port that it is here and
//! syncs with the vault's devices it hears (see
//! `pkm_mesh_native::discovery`); `--announce` changes where it sends,
//! by default the local network's broadcast address. The
//! vault is written only with `--allow-write`. The recovery kit's words go to a private file
//! (0600), never to the terminal or a log.

use std::{
    collections::{BTreeSet, HashMap},
    net::{SocketAddr, TcpListener, TcpStream, UdpSocket},
    path::PathBuf,
    process::ExitCode,
    sync::Mutex,
};

use pkm_mesh::{MemberKey, RecoveryKit, membership::DeviceKey, pairing};
use pkm_mesh_native::{discovery, noise::NoiseConn, state::MeshState};
use pkm_vault_fs::Vault;

struct Args {
    command: String,
    values: HashMap<String, String>,
    flags: Vec<String>,
}

impl Args {
    fn parse() -> Result<Self, String> {
        let mut args = std::env::args().skip(1);
        let command = args.next().ok_or("missing command")?;
        let mut values = HashMap::new();
        let mut flags = Vec::new();
        while let Some(arg) = args.next() {
            if arg == "--allow-write" || arg == "--yes" {
                flags.push(arg);
                continue;
            }
            let value = args.next().ok_or(format!("{arg} needs a value"))?;
            values.insert(arg, value);
        }
        Ok(Self {
            command,
            values,
            flags,
        })
    }
    fn get(&self, name: &str) -> Result<&str, String> {
        self.values
            .get(name)
            .map(String::as_str)
            .ok_or(format!("missing {name}"))
    }
    fn path(&self, name: &str) -> Result<PathBuf, String> {
        self.get(name).map(PathBuf::from)
    }
}

fn open_vault(args: &Args) -> Result<Vault, String> {
    if !args.flags.iter().any(|flag| flag == "--allow-write") {
        return Err("syncing writes to the vault: pass --allow-write".into());
    }
    Vault::open(args.path("--vault")?).map_err(|error| format!("vault: {error}"))
}

fn report(state: &mut MeshState, vault: &Vault, when: &str) -> Result<(), String> {
    let report = state
        .reconcile(vault)
        .map_err(|error| format!("reconcile {when}: {error:?}"))?;
    println!(
        "reconciled {when}: {} taken, {} written, {} shadowed",
        report.taken.len(),
        report.written.len(),
        report.shadowed.len()
    );
    Ok(())
}

/// One session over a fresh connection, then a reconcile; failures are
/// printed and the device carries on (peers come and go).
/// The state, if it becomes free within a second.
fn wait_briefly(state: &Mutex<MeshState>) -> Option<std::sync::MutexGuard<'_, MeshState>> {
    for _ in 0..50 {
        match state.try_lock() {
            Ok(guard) => return Some(guard),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => return Some(poisoned.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(std::time::Duration::from_millis(20))
            }
        }
    }
    None
}

fn session(state: &Mutex<MeshState>, vault: &Vault, stream: TcpStream, initiator: bool) {
    let result = NoiseConn::handshake(stream, initiator)
        .map_err(|error| error.to_string())
        .and_then(|mut conn| {
            let mut state = if initiator {
                state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
            } else {
                // This device may itself be in a session with the peer that
                // is connecting, each waiting on the other: an incoming
                // session waits a moment and then gives way.
                wait_briefly(state).ok_or("busy with another session; try again")?
            };
            // Edits made since the last reconcile go out in this session.
            report(&mut state, vault, "before a session")?;
            let outcome = state
                .sync_over(&mut conn, initiator)
                .map_err(|error| format!("{error:?}"))?;
            report(&mut state, vault, "after a session")?;
            Ok(outcome)
        });
    match result {
        Ok(outcome) => println!(
            "synced with {}: {} received, {} sent",
            outcome.peer.hex(),
            outcome.received,
            outcome.sent
        ),
        Err(message) => println!("session failed: {message}"),
    }
}

fn keep_running(
    state: MeshState,
    vault: Vault,
    listener: TcpListener,
    peers: Vec<String>,
    discovery: Option<(UdpSocket, SocketAddr)>,
    interval: u64,
    rounds: Option<u64>,
) -> Result<(), String> {
    let vault_id = state.device.roster.create_op().id().hex();
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let instance = discovery::instance();
    let state = Mutex::new(state);
    let heard: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    let vault = &vault;
    std::thread::scope(|scope| {
        let (state, heard) = (&state, &heard);
        scope.spawn(move || {
            for stream in listener.incoming().flatten() {
                session(state, vault, stream, false);
            }
        });
        let announce = discovery.map(|(socket, to)| {
            let listening = socket.try_clone().expect("a UDP socket can be cloned");
            let vault_id = vault_id.clone();
            scope.spawn(move || {
                let mut buffer = [0u8; 64];
                while let Ok((length, from)) = listening.recv_from(&mut buffer) {
                    let hour = discovery::hour_now();
                    if let Some(port) =
                        discovery::decode(&buffer[..length], instance, &vault_id, hour)
                    {
                        let peer = SocketAddr::new(from.ip(), port).to_string();
                        let mut heard = heard.lock().unwrap_or_else(|p| p.into_inner());
                        if heard.insert(peer.clone()) {
                            println!("discovered {peer}");
                        }
                    }
                }
            });
            (socket, to)
        });
        let mut round = 0;
        loop {
            if let Some((socket, to)) = &announce {
                let tag = discovery::tag(&vault_id, discovery::hour_now());
                if let Err(error) = socket.send_to(&discovery::encode(instance, &tag, port), to) {
                    println!("announce failed: {error}");
                }
            }
            let mut peers = peers.clone();
            peers.extend(
                heard
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .iter()
                    .cloned(),
            );
            peers.sort();
            peers.dedup();
            {
                let mut state = state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if let Err(message) = report(&mut state, vault, "on schedule") {
                    println!("{message}");
                }
            }
            for peer in &peers {
                match TcpStream::connect(peer.as_str()) {
                    Ok(stream) => session(state, vault, stream, true),
                    Err(error) => println!("{peer} unreachable: {error}"),
                }
            }
            round += 1;
            if rounds.is_some_and(|rounds| round >= rounds) {
                // Wait for a session in progress, then exit, leaving the
                // listener behind.
                let _quiet = state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                std::process::exit(0);
            }
            // Up to half a second of jitter, so two devices that connect
            // to each other at the same moment drift apart.
            let mut jitter = [0u8; 2];
            getrandom::fill(&mut jitter).ok();
            let jitter = u64::from(u16::from_be_bytes(jitter)) % 500;
            std::thread::sleep(std::time::Duration::from_millis(interval * 1000 + jitter));
        }
    })
}

fn run() -> Result<(), String> {
    let args = Args::parse()?;
    let state_dir = args.path("--state")?;
    match args.command.as_str() {
        "create" => {
            let kit = RecoveryKit::generate();
            let words = kit.words().join(" ");
            let kit_file = args.path("--kit-file")?;
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            std::io::Write::write_all(
                &mut options
                    .open(&kit_file)
                    .map_err(|error| format!("kit file: {error}"))?,
                format!("{words}\n").as_bytes(),
            )
            .map_err(|error| format!("kit file: {error}"))?;
            let root = kit.root_key("");
            let state = MeshState::create_first(&state_dir, &root, args.get("--name")?)
                .map_err(|error| format!("{error:?}"))?;
            println!(
                "created; this device is {}",
                state.device.member_key().hex()
            );
        }
        "pair" => {
            let vault = open_vault(&args)?;
            let mut state = MeshState::open(&state_dir).map_err(|error| format!("{error:?}"))?;
            report(&mut state, &vault, "before")?;
            let listener =
                TcpListener::bind(args.get("--listen")?).map_err(|error| error.to_string())?;
            let code = pairing::new_code();
            println!("pairing code: {code}");
            println!(
                "listening on {}",
                listener.local_addr().map_err(|e| e.to_string())?
            );
            let stream = listener.accept().map_err(|error| error.to_string())?.0;
            let mut conn =
                NoiseConn::handshake(stream, false).map_err(|error| error.to_string())?;
            let yes = args.flags.iter().any(|flag| flag == "--yes");
            let approved = pairing::host(&mut state.device, &mut conn, &code, &mut |name, key| {
                if yes {
                    return Some(name.to_owned());
                }
                println!("approve device \"{name}\" ({})? [y/N]", &key.hex()[..16]);
                let mut answer = String::new();
                std::io::stdin().read_line(&mut answer).ok()?;
                matches!(answer.trim(), "y" | "Y" | "yes").then(|| name.to_owned())
            })
            .map_err(|error| format!("pairing: {error:?}"))?;
            state.flush().map_err(|error| error.to_string())?;
            println!("approved {}", approved.hex());
            let outcome = state
                .sync_over(&mut conn, false)
                .map_err(|error| format!("session: {error:?}"))?;
            println!(
                "synced: {} received, {} sent",
                outcome.received, outcome.sent
            );
            report(&mut state, &vault, "after")?;
        }
        "join" => {
            let vault = open_vault(&args)?;
            if MeshState::exists(&state_dir) {
                return Err("a device already lives in this state folder".into());
            }
            let stream =
                TcpStream::connect(args.get("--peer")?).map_err(|error| error.to_string())?;
            let mut conn = NoiseConn::handshake(stream, true).map_err(|error| error.to_string())?;
            let device = pairing::join(
                &mut conn,
                args.get("--code")?,
                args.get("--name")?,
                DeviceKey::generate(),
            )
            .map_err(|error| format!("pairing: {error:?}"))?;
            let mut state = MeshState::create_paired(&state_dir, device)
                .map_err(|error| format!("{error:?}"))?;
            println!("joined; this device is {}", state.device.member_key().hex());
            let outcome = state
                .sync_over(&mut conn, true)
                .map_err(|error| format!("session: {error:?}"))?;
            println!(
                "synced: {} received, {} sent",
                outcome.received, outcome.sent
            );
            report(&mut state, &vault, "after")?;
        }
        "approve" => {
            let mut state = MeshState::open(&state_dir).map_err(|error| format!("{error:?}"))?;
            let device = MemberKey::from_hex(args.get("--device")?).ok_or("device is not a key")?;
            state
                .device
                .approve(device, args.get("--name")?)
                .map_err(|error| format!("{error:?}"))?;
            state.flush().map_err(|error| error.to_string())?;
            println!("approved");
        }
        "remove" => {
            let mut state = MeshState::open(&state_dir).map_err(|error| format!("{error:?}"))?;
            let device = MemberKey::from_hex(args.get("--device")?).ok_or("device is not a key")?;
            let removed = state
                .device
                .remove_stolen(device)
                .map_err(|error| format!("{error:?}"))?;
            state.flush().map_err(|error| error.to_string())?;
            println!("removed {} device(s)", removed.len());
        }
        "serve" | "sync" => {
            let vault = open_vault(&args)?;
            let mut state = MeshState::open(&state_dir).map_err(|error| format!("{error:?}"))?;
            report(&mut state, &vault, "before")?;
            let initiator = args.command == "sync";
            let stream = if initiator {
                TcpStream::connect(args.get("--peer")?).map_err(|error| error.to_string())?
            } else {
                let listener =
                    TcpListener::bind(args.get("--listen")?).map_err(|error| error.to_string())?;
                println!(
                    "listening on {}",
                    listener.local_addr().map_err(|e| e.to_string())?
                );
                listener.accept().map_err(|error| error.to_string())?.0
            };
            let mut conn =
                NoiseConn::handshake(stream, initiator).map_err(|error| error.to_string())?;
            let outcome = state
                .sync_over(&mut conn, initiator)
                .map_err(|error| format!("session: {error:?}"))?;
            println!(
                "synced with {}: {} received, {} sent",
                outcome.peer.hex(),
                outcome.received,
                outcome.sent
            );
            report(&mut state, &vault, "after")?;
        }
        "run" => {
            let vault = open_vault(&args)?;
            let state = MeshState::open(&state_dir).map_err(|error| format!("{error:?}"))?;
            let listener =
                TcpListener::bind(args.get("--listen")?).map_err(|error| error.to_string())?;
            println!(
                "listening on {}",
                listener.local_addr().map_err(|e| e.to_string())?
            );
            let peers: Vec<String> = args
                .get("--peers")
                .map(|list| list.split(',').map(str::to_owned).collect())
                .unwrap_or_default();
            let interval: u64 = args
                .get("--interval")
                .unwrap_or("5")
                .parse()
                .map_err(|_| "interval is not a number")?;
            let rounds: Option<u64> = match args.get("--rounds") {
                Ok(text) => Some(text.parse().map_err(|_| "rounds is not a number")?),
                Err(_) => None,
            };
            let discovery = match args.get("--discover") {
                Ok(port) => {
                    let port: u16 = port.parse().map_err(|_| "discover is not a port")?;
                    let socket = discovery::socket(port).map_err(|error| error.to_string())?;
                    let to: SocketAddr = args
                        .get("--announce")
                        .unwrap_or(&format!("255.255.255.255:{port}"))
                        .parse()
                        .map_err(|_| "announce is not an address")?;
                    Some((socket, to))
                }
                Err(_) => None,
            };
            keep_running(state, vault, listener, peers, discovery, interval, rounds)?;
        }
        other => return Err(format!("unknown command {other}")),
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("pkm-mesh: {message}");
            ExitCode::FAILURE
        }
    }
}
