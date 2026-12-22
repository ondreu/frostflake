//! `pkm-mesh-net`: the mesh across networks over iroh, for synthetic
//! vaults until the prototype exists. The device's state folder is the one
//! `pkm-mesh` creates and pairs (`create`, `pair`, `join`).
//!
//!   pkm-mesh-net run --state DIR --vault DIR --bind ADDR
//!                    [--relay URL | --relay-link FILE] [--relay-ca PEM_FILE]
//!                    [--peer KEY@HOST:PORT,...] [--interval SECONDS]
//!                    [--rounds N] --allow-write
//!
//! It prints this device's key and addresses, accepts sessions at any
//! time, and every interval dials each other member of the vault by its
//! key: through the relay (the user's own `iroh-relay`, or `pkm-relay` by
//! the link it prints, kept in a file; no other server is used) and at any `--peer` address given for that key. Members it has
//! no way to reach are skipped.

use std::{collections::HashMap, net::SocketAddr, path::PathBuf, process::ExitCode, sync::Mutex};

use pkm_mesh::MemberKey;
use pkm_mesh_iroh::{Address, Node, Relay};
use pkm_mesh_native::{
    contacts::Via,
    relay::RelayLink,
    running::{self, report},
    state::MeshState,
};
use pkm_vault_fs::Vault;

struct Args {
    values: HashMap<String, String>,
    allow_write: bool,
}

impl Args {
    fn get(&self, name: &str) -> Result<&str, String> {
        self.values
            .get(name)
            .map(String::as_str)
            .ok_or(format!("missing {name}"))
    }
}

fn parse() -> Result<(String, Args), String> {
    let mut args = std::env::args().skip(1);
    let command = args.next().ok_or("missing command")?;
    let mut values = HashMap::new();
    let mut allow_write = false;
    while let Some(arg) = args.next() {
        if arg == "--allow-write" {
            allow_write = true;
            continue;
        }
        let value = args.next().ok_or(format!("{arg} needs a value"))?;
        values.insert(arg, value);
    }
    Ok((
        command,
        Args {
            values,
            allow_write,
        },
    ))
}

/// `KEY@HOST:PORT,...` into direct addresses per key.
fn peers(text: &str) -> Result<HashMap<MemberKey, Vec<SocketAddr>>, String> {
    let mut out: HashMap<MemberKey, Vec<SocketAddr>> = HashMap::new();
    for item in text.split(',').filter(|item| !item.is_empty()) {
        let (key, addr) = item.split_once('@').ok_or("a peer is KEY@HOST:PORT")?;
        let key = MemberKey::from_hex(key).ok_or("a peer's key is not a key")?;
        let addr = addr
            .parse()
            .map_err(|_| "a peer's address is not HOST:PORT")?;
        out.entry(key).or_default().push(addr);
    }
    Ok(out)
}

fn relay(args: &Args) -> Result<Option<Relay>, String> {
    let ca = match args.get("--relay-ca") {
        Ok(file) => pkm_mesh_iroh::certificates(file.as_ref())
            .map_err(|error| format!("relay CA: {error}"))?,
        Err(_) => Vec::new(),
    };
    if let Ok(file) = args.get("--relay-link") {
        let text = std::fs::read_to_string(file).map_err(|error| format!("relay link: {error}"))?;
        let link = RelayLink::parse(&text).ok_or("the file holds no relay link")?;
        let relay = Relay::from_link(&link, ca).map_err(|error| format!("{error:?}"))?;
        return Ok(Some(relay));
    }
    let Ok(url) = args.get("--relay") else {
        return Ok(None);
    };
    Ok(Some(Relay {
        url: url.parse().map_err(|_| "relay is not a URL")?,
        token: None,
        ca,
    }))
}

fn print(message: &str) {
    println!("{message}");
}

fn run() -> Result<(), String> {
    let (command, args) = parse()?;
    if command != "run" {
        return Err(format!("unknown command {command}"));
    }
    if !args.allow_write {
        return Err("syncing writes to the vault: pass --allow-write".into());
    }
    let vault = Vault::open(args.get("--vault")?).map_err(|error| format!("vault: {error}"))?;
    let state =
        MeshState::open(&PathBuf::from(args.get("--state")?)).map_err(|error| error.to_string())?;
    let relay = relay(&args)?;
    let direct = peers(args.get("--peer").unwrap_or(""))?;
    let interval: u64 = args
        .get("--interval")
        .unwrap_or("5")
        .parse()
        .map_err(|_| "interval is not a number")?;
    let rounds: Option<u64> = match args.get("--rounds") {
        Ok(text) => Some(text.parse().map_err(|_| "rounds is not a number")?),
        Err(_) => None,
    };
    let bind: SocketAddr = args
        .get("--bind")?
        .parse()
        .map_err(|_| "bind is not HOST:PORT")?;
    let node = Node::bind(state.device.key.secret(), bind, relay.clone())
        .map_err(|error| format!("{error:?}"))?;
    let me = state.device.member_key();
    let address = node.address();
    println!("device {}", me.hex());
    for addr in &address.direct {
        println!("listening on {addr}");
    }
    let state = Mutex::new(state);
    let vault = &vault;
    std::thread::scope(|scope| {
        let (state, node) = (&state, &node);
        scope.spawn(move || {
            loop {
                match node.accept() {
                    Ok((mut conn, _)) => {
                        // One thread per connection, so a long session does
                        // not block the handshakes queued behind it (the
                        // same stall as the LAN accept loop; bug B1).
                        scope.spawn(move || {
                            running::session(state, vault, &mut conn, false, Via::Internet, &print);
                            conn.finish();
                        });
                    }
                    Err(pkm_mesh_iroh::IrohError::Closed) => break,
                    Err(error) => println!("session failed: {error:?}"),
                }
            }
        });
        let mut round = 0;
        loop {
            let members: Vec<MemberKey> = {
                let mut state = state.lock().unwrap_or_else(|p| p.into_inner());
                if let Err(message) = report(&mut state, vault, "on schedule", &print) {
                    println!("{message}");
                }
                state.device.roster.members().into_keys().collect()
            };
            for member in members.into_iter().filter(|member| *member != me) {
                let to = Address {
                    key: member.0,
                    relay: relay.as_ref().map(|relay| relay.url.clone()),
                    direct: direct.get(&member).cloned().unwrap_or_default(),
                };
                if to.relay.is_none() && to.direct.is_empty() {
                    continue;
                }
                match node.connect(&to) {
                    Ok(mut conn) => {
                        running::session(state, vault, &mut conn, true, Via::Internet, &print);
                        conn.finish();
                    }
                    Err(error) => println!("{} unreachable: {error:?}", &member.hex()[..16]),
                }
            }
            round += 1;
            if rounds.is_some_and(|rounds| round >= rounds) {
                let _quiet = state.lock().unwrap_or_else(|p| p.into_inner());
                std::process::exit(0);
            }
            running::pause(interval);
        }
    })
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("pkm-mesh-net: {message}");
            ExitCode::FAILURE
        }
    }
}
