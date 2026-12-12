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
//!   pkm-mesh add     --state DIR --device KEY --name NAME (re-admit a
//!                    removed device; its post-removal writes stay hidden)
//!   pkm-mesh status  --state DIR [--json]         (read-only inspection:
//!                    pending conflicts, version listings, log size; works
//!                    while the device process runs)
//!   pkm-mesh history --state DIR --path PATH [--json] (one path's versions)
//!   pkm-mesh devices --state DIR                  (the device map's data)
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
    collections::HashMap,
    net::{TcpListener, TcpStream},
    path::PathBuf,
    process::ExitCode,
};

use pkm_mesh::{MemberKey, MembershipError, RecoveryKit, membership::DeviceKey, pairing};
use pkm_mesh_native::{
    contacts::Via,
    noise::NoiseConn,
    running::report,
    service::{LanSettings, MeshService},
    state::{DeviceStatus, MeshState, StateError, status},
};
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
            if arg == "--allow-write" || arg == "--yes" || arg == "--json" {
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

fn print(message: &str) {
    println!("{message}");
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
            let mut state = MeshState::open(&state_dir).map_err(|error| error.to_string())?;
            report(&mut state, &vault, "before", &print)?;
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
            if let Err(error) = state.record_contact(outcome.peer, Via::Lan, &outcome) {
                println!("contacts not saved: {error}");
            }
            println!(
                "synced: {} received, {} sent",
                outcome.received, outcome.sent
            );
            report(&mut state, &vault, "after", &print)?;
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
            if let Err(error) = state.record_contact(outcome.peer, Via::Lan, &outcome) {
                println!("contacts not saved: {error}");
            }
            println!(
                "synced: {} received, {} sent",
                outcome.received, outcome.sent
            );
            report(&mut state, &vault, "after", &print)?;
        }
        "approve" => {
            let mut state = MeshState::open(&state_dir).map_err(|error| error.to_string())?;
            let device = MemberKey::from_hex(args.get("--device")?).ok_or("device is not a key")?;
            state
                .device
                .approve(device, args.get("--name")?)
                .map_err(|error| format!("{error:?}"))?;
            state.flush().map_err(|error| error.to_string())?;
            println!("approved");
        }
        "remove" => {
            let mut state = MeshState::open(&state_dir).map_err(|error| error.to_string())?;
            let device = MemberKey::from_hex(args.get("--device")?).ok_or("device is not a key")?;
            // A refused cascade (caller not a member, or the cascade
            // would include the caller) exits non-zero and prints no
            // "removed" line (B3 decision 1).
            let removed = state
                .device
                .remove_stolen(device)
                .map_err(|error| match error {
                    MembershipError::NotAMember(_) => {
                        "refused: this device is not a member, so its removal would not count"
                            .to_string()
                    }
                    MembershipError::WouldRemoveSelf(_) => {
                        "refused: the removal cascade includes this device; \
                         remove from another device, or use the recovery kit"
                            .to_string()
                    }
                })?;
            state.flush().map_err(|error| error.to_string())?;
            println!("removed {} device(s)", removed.len());
        }
        "serve" | "sync" => {
            let vault = open_vault(&args)?;
            let mut state = MeshState::open(&state_dir).map_err(|error| error.to_string())?;
            report(&mut state, &vault, "before", &print)?;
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
            if let Err(error) = state.record_contact(outcome.peer, Via::Lan, &outcome) {
                println!("contacts not saved: {error}");
            }
            println!(
                "synced with {}: {} received, {} sent",
                outcome.peer.hex(),
                outcome.received,
                outcome.sent
            );
            report(&mut state, &vault, "after", &print)?;
        }
        "run" => {
            let vault = open_vault(&args)?;
            let state = MeshState::open(&state_dir).map_err(|error| error.to_string())?;
            let settings = LanSettings {
                listen: args.get("--listen")?.to_owned(),
                peers: args
                    .get("--peers")
                    .map(|list| list.split(',').map(str::to_owned).collect())
                    .unwrap_or_default(),
                discover: match args.get("--discover") {
                    Ok(port) => Some(port.parse().map_err(|_| "discover is not a port")?),
                    Err(_) => None,
                },
                announce: match args.get("--announce") {
                    Ok(to) => Some(to.parse().map_err(|_| "announce is not an address")?),
                    Err(_) => None,
                },
                interval: args
                    .get("--interval")
                    .unwrap_or("5")
                    .parse()
                    .map_err(|_| "interval is not a number")?,
            };
            let rounds: Option<u64> = match args.get("--rounds") {
                Ok(text) => Some(text.parse().map_err(|_| "rounds is not a number")?),
                Err(_) => None,
            };
            let service = MeshService::start(
                state,
                vault,
                settings,
                Box::new(|message| println!("{message}")),
            )?;
            println!("listening on {}", service.listening());
            service.run(rounds);
            // Wait for a session in progress, then exit, leaving the
            // listener behind.
            let _quiet = service.quiet();
            std::process::exit(0);
        }
        "add" => {
            let mut state = MeshState::open(&state_dir).map_err(|error| error.to_string())?;
            let device = MemberKey::from_hex(args.get("--device")?).ok_or("device is not a key")?;
            state
                .device
                .approve(device, args.get("--name")?)
                .map_err(|error| format!("{error:?}"))?;
            state.flush().map_err(|error| error.to_string())?;
            println!("approved");
        }
        "status" => {
            // Read-only inspection: never takes the owner lock, so it
            // works while the device process runs (mesh stress hunt).
            let report = status(&state_dir).map_err(|error| error.to_string())?;
            if args.flags.iter().any(|flag| flag == "--json") {
                println!(
                    "{}",
                    serde_json::to_string(&report).map_err(|error| error.to_string())?
                );
            } else {
                for pending in &report.pending {
                    println!("pending {} heads={}", pending.path, pending.heads.join(","));
                }
                for (path, revisions) in &report.versions {
                    println!("{}: {} versions", path, revisions.len());
                }
                println!(
                    "log_bytes={} resident_bytes={} pending={} paths={}",
                    report.log_bytes,
                    report.resident_bytes,
                    report.pending.len(),
                    report.versions.len()
                );
            }
        }
        "history" => {
            let path = args.get("--path")?;
            let report = status(&state_dir).map_err(|error| error.to_string())?;
            let entries: Vec<&Vec<String>> = report
                .versions
                .iter()
                .filter(|(candidate, _)| candidate == path)
                .map(|(_, revisions)| revisions)
                .collect();
            if entries.is_empty() {
                return Err(format!("no history for path {path}"));
            }
            if args.flags.iter().any(|flag| flag == "--json") {
                println!(
                    "{}",
                    serde_json::json!({ "path": path, "versions": entries[0] })
                );
            } else {
                for revision in entries[0].iter() {
                    println!("{revision}");
                }
            }
        }
        "devices" => {
            let state = MeshState::open(&state_dir).map_err(|error| error.to_string())?;
            let now = pkm_mesh_native::contacts::now();
            for device in state.devices() {
                let status = match device.status {
                    DeviceStatus::ThisDevice => "this device",
                    DeviceStatus::Member => "member",
                    DeviceStatus::Removed => "removed",
                    DeviceStatus::RemovedSelf => "removed (this device)",
                };
                let seen = match &device.contact {
                    Some(contact) => format!(
                        "last synced {}s ago over {:?}, {} sessions, {} received, {} sent",
                        now.saturating_sub(contact.last),
                        contact.via,
                        contact.sessions,
                        contact.received,
                        contact.sent
                    ),
                    None => "never synced with this device".into(),
                };
                println!(
                    "{} {:?} ({status}): {seen}",
                    &device.key.hex()[..16],
                    device.name
                );
            }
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
