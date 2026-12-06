//! `pkm-mesh`: serverless sync between two devices on a LAN, for synthetic
//! vaults until the prototype exists.
//!
//!   pkm-mesh create  --state DIR --name NAME --kit-file FILE
//!   pkm-mesh invite  --state DIR                  (prints a pairing code)
//!   pkm-mesh join    --state DIR --invite CODE    (prints this device's key)
//!   pkm-mesh approve --state DIR --device KEY --name NAME
//!   pkm-mesh remove  --state DIR --device KEY     (and what it admitted)
//!   pkm-mesh serve   --state DIR --vault DIR --listen ADDR --allow-write
//!   pkm-mesh sync    --state DIR --vault DIR --peer ADDR --allow-write
//!   pkm-mesh run     --state DIR --vault DIR --listen ADDR [--peers A,B]
//!                    [--interval SECONDS] [--rounds N] --allow-write
//!
//! `serve` reconciles the vault, accepts one peer, syncs, and reconciles
//! again; `sync` does the same as the connecting side. `run` keeps going:
//! it accepts peers at any time and, every interval, reconciles the vault
//! and syncs with each listed peer (`--rounds` stops it, for tests). The
//! vault is written only with `--allow-write`. The recovery kit's words go to a private file
//! (0600), never to the terminal or a log.

use std::{
    collections::HashMap,
    net::{TcpListener, TcpStream},
    path::PathBuf,
    process::ExitCode,
    sync::Mutex,
};

use pkm_mesh::{
    MemberKey, RecoveryKit, Signer,
    store::{Record, frame, read},
};
use pkm_mesh_native::{noise::NoiseConn, state::MeshState};
use pkm_vault_fs::Vault;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(text.get(index..index + 2)?, 16).ok())
        .collect()
}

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
            if arg == "--allow-write" {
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
fn session(state: &Mutex<MeshState>, vault: &Vault, stream: TcpStream, initiator: bool) {
    let result = NoiseConn::handshake(stream, initiator)
        .map_err(|error| error.to_string())
        .and_then(|mut conn| {
            let mut state = state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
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
    interval: u64,
    rounds: Option<u64>,
) -> Result<(), String> {
    let state = Mutex::new(state);
    let vault = &vault;
    std::thread::scope(|scope| {
        let state = &state;
        scope.spawn(move || {
            for stream in listener.incoming().flatten() {
                session(state, vault, stream, false);
            }
        });
        let mut round = 0;
        loop {
            {
                let mut state = state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if let Err(message) = report(&mut state, vault, "on schedule") {
                    println!("{message}");
                }
            }
            for peer in &peers {
                match TcpStream::connect(peer) {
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
            std::thread::sleep(std::time::Duration::from_secs(interval));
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
        "invite" => {
            let state = MeshState::open(&state_dir).map_err(|error| format!("{error:?}"))?;
            let create = state.device.roster.create_op().clone();
            println!("{}", hex(&frame(&Record::Op(create))));
        }
        "join" => {
            let bytes = unhex(args.get("--invite")?).ok_or("invite is not hex")?;
            let (records, _) = read(&bytes);
            let Some(Record::Op(create)) = records.into_iter().next() else {
                return Err("invite is not a pairing code".into());
            };
            let state = MeshState::create_joining(&state_dir, create)
                .map_err(|error| format!("{error:?}"))?;
            println!("{}", state.device.key.member_key().hex());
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
            keep_running(state, vault, listener, peers, interval, rounds)?;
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
