//! One device of a pairing as a process of its own, for
//! `scripts/pairing_networks.py`: the calls the app makes, with a user who
//! always says yes. Codes and links go through private files, never argv or
//! output.
//!
//! ```text
//! pair_probe member DIR SECONDS   create DIR/vault and DIR/state, open a window
//! pair_probe join DIR FILE SECONDS   join with the code or QR text in FILE
//! pair_probe show DIR SECONDS     join by showing a code, in the same files
//! pair_probe run DIR              keep an existing device running
//! ```
//!
//! `member` writes `DIR/code`, `DIR/invite` (the text of the QR code) and
//! `DIR/qr` (its size and squares). Each device let in is followed by another
//! window, with files named `code2` and so on. A device whose name is put in
//! `DIR/remove` is removed. A code put in `DIR/call`, of a new device that
//! shows one, is scanned instead of showing one here.
//!
//! `PKM_TEST_RELAY` names a file with the link of the user's own relay (for
//! `member`), `PKM_TEST_COMMON_RELAY` one with the relay both apps know, and
//! `PKM_TEST_RELAY_CA` a DER file with the certificate to trust for them.

use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
    thread,
    time::Duration,
};

use pkm_mesh_iroh::{Node, Relay, open_meeting};
use pkm_mesh_native::{
    internet::Internet,
    pair::{
        CallOptions, HostOptions, Invite, JoinOptions, JoinStatus, Joiner, PairingHost,
        PairingStatus, ShowOptions,
    },
    relay::{RelayChoice, RelayLink},
    service::{LanSettings, MeshService},
    setup::{DISCOVERY_PORT, KitDraft},
    state::MeshState,
};
use pkm_vault_fs::Vault;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["member", dir, seconds] => member(Path::new(dir), seconds.parse().expect("seconds")),
        ["join", dir, file, seconds] => join(
            Path::new(dir),
            Path::new(file),
            seconds.parse().expect("seconds"),
        ),
        ["show", dir, seconds] => show(Path::new(dir), seconds.parse().expect("seconds")),
        ["run", dir] => {
            let dir = Path::new(dir);
            let state = MeshState::open(&dir.join("state")).expect("a device");
            let service = serve(state, &dir.join("vault"));
            if let Some(link) = link("PKM_TEST_RELAY") {
                use_relay(&service, &link);
            }
            println!("running");
            loop {
                thread::park();
            }
        }
        _ => panic!("see the source for the arguments"),
    }
}

fn link(variable: &str) -> Option<RelayLink> {
    let text = fs::read_to_string(env::var_os(variable)?).expect("the relay file");
    Some(RelayLink::parse(&text).expect("a relay link"))
}

fn ca() -> Vec<Vec<u8>> {
    env::var_os("PKM_TEST_RELAY_CA")
        .map(|file| fs::read(file).expect("the certificate"))
        .into_iter()
        .collect()
}

fn secret_file(path: PathBuf, text: &str) {
    let aside = path.with_extension("new");
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&aside).expect("a new file");
    file.write_all(text.as_bytes()).expect("written");
    fs::rename(aside, path).expect("renamed");
}

/// The QR code as the app draws it: "1" dark, "0" light, row by row.
fn qr(text: &str) -> String {
    let code = qrcodegen::QrCode::encode_text(text, qrcodegen::QrCodeEcc::Medium).expect("a code");
    let size = code.size();
    let squares = (0..size * size).map(|at| code.get_module(at % size, at / size));
    let squares: String = squares.map(|dark| if dark { '1' } else { '0' }).collect();
    format!("{size}\n{squares}\n")
}

fn serve(state: MeshState, vault: &Path) -> Arc<MeshService> {
    let service = MeshService::start(
        state,
        Vault::open(vault).expect("a vault"),
        LanSettings {
            listen: "0.0.0.0:0".into(),
            peers: Vec::new(),
            discover: Some(DISCOVERY_PORT),
            announce: None,
            interval: 5,
        },
        Box::new(|line| println!("log {line}")),
    )
    .expect("the service starts");
    service.spawn();
    service
}

fn member(dir: &Path, seconds: u64) {
    let vault = dir.join("vault");
    fs::create_dir_all(&vault).expect("a vault folder");
    fs::write(vault.join("Note.md"), "from the desk\n").expect("a note");
    let state = KitDraft::new()
        .create_group(&dir.join("state"), "Desk")
        .expect("a new group");
    let service = serve(state, &vault);
    if let Some(link) = link("PKM_TEST_RELAY") {
        use_relay(&service, &link);
    }
    let mut window = 1;
    loop {
        let which = if window == 1 {
            String::new()
        } else {
            window.to_string()
        };
        let_in(dir, seconds, Arc::clone(&service), &which);
        window += 1;
    }
}

/// Syncs through a relay from now on, as the app does.
fn use_relay(service: &Arc<MeshService>, link: &RelayLink) {
    let relay = Relay::from_link(link, ca()).expect("a relay");
    let open = |key| {
        let node = Node::bind(key, ([0, 0, 0, 0], 0).into(), Some(relay.clone()));
        let node = node.map_err(|error| format!("{error:?}"))?;
        Ok(Arc::new(node) as Arc<dyn Internet>)
    };
    service.set_internet(Some(&open)).expect("the internet");
}

/// Shows one code until a device is in.
fn let_in(dir: &Path, seconds: u64, service: Arc<MeshService>, which: &str) {
    let adopting = Arc::clone(&service);
    let removing = Arc::clone(&service);
    let calling = Arc::clone(&service);
    let mut host = PairingHost::open(
        service,
        HostOptions {
            listen_host: "0.0.0.0".into(),
            listen_port: 0,
            announce: Some(([255, 255, 255, 255], DISCOVERY_PORT).into()),
            lifetime: Duration::from_secs(seconds),
            notebook: "Garden".into(),
            server_key: None,
            relay: link("PKM_TEST_RELAY").map_or(RelayChoice::Unset, RelayChoice::On),
            common_relay: link("PKM_TEST_COMMON_RELAY"),
            meeting: Some(open_meeting(ca())),
            adopt: Some(Box::new(move |link: &RelayLink| use_relay(&adopting, link))),
        },
    )
    .expect("a window");
    let mut shown = String::new();
    let mut told = false;
    loop {
        let status = host.status();
        if let PairingStatus::Waiting {
            code,
            invite,
            relays,
            ..
        } = &status
            && !told
            && relays.iter().all(|relay| relay.state != "connecting")
        {
            told = true;
            println!("relays {relays:?}");
            secret_file(dir.join(format!("qr{which}")), &qr(invite));
            secret_file(dir.join(format!("invite{which}")), invite);
            secret_file(dir.join(format!("code{which}")), code);
        }
        if matches!(status, PairingStatus::Approve { .. }) {
            host.answer(true);
        }
        let now = format!("{status:?}");
        if now != shown {
            println!("{now}");
            shown = now;
        }
        if matches!(status, PairingStatus::Added { .. }) {
            return;
        }
        if let Ok(code) = fs::read_to_string(dir.join("call")) {
            fs::remove_file(dir.join("call")).expect("read once");
            host.cancel();
            let adopting = Arc::clone(&calling);
            host = PairingHost::call(
                Arc::clone(&calling),
                CallOptions {
                    invite: Invite::parse(&code).expect("a code"),
                    call: Some(([255, 255, 255, 255], DISCOVERY_PORT).into()),
                    notebook: "Garden".into(),
                    server_key: None,
                    relay: link("PKM_TEST_RELAY").map_or(RelayChoice::Unset, RelayChoice::On),
                    common_relay: link("PKM_TEST_COMMON_RELAY"),
                    tries: dir.join("tries"),
                    meeting: Some(open_meeting(ca())),
                    search: Duration::from_secs(60),
                    adopt: Some(Box::new(move |link: &RelayLink| use_relay(&adopting, link))),
                },
            );
        }
        if let Ok(name) = fs::read_to_string(dir.join("remove")) {
            let devices = removing.status().devices;
            let named = devices.into_iter().filter(|device| device.name == name);
            let keys: Vec<String> = named
                .map(|device| device.key.hex()[..16].to_owned())
                .collect();
            removing.remove_devices(&keys).expect("removed");
            fs::remove_file(dir.join("remove")).expect("done");
        }
        thread::sleep(Duration::from_millis(50));
    }
}

fn join(dir: &Path, file: &Path, seconds: u64) {
    let vault = dir.join("vault");
    fs::create_dir_all(&vault).expect("a vault folder");
    let text = fs::read_to_string(file).expect("the code file");
    let invite = Invite::parse(&text).expect("a code");
    let joiner = Joiner::new(JoinOptions {
        invite,
        name: "Phone".into(),
        call: Some(([255, 255, 255, 255], DISCOVERY_PORT).into()),
        common_relay: link("PKM_TEST_COMMON_RELAY"),
        tries: dir.join("tries"),
        meeting: Some(open_meeting(ca())),
        search: Duration::from_secs(seconds),
    });
    settle(dir, &vault, &joiner);
}

/// A new device that shows the code.
fn show(dir: &Path, seconds: u64) {
    let vault = dir.join("vault");
    fs::create_dir_all(&vault).expect("a vault folder");
    let joiner = Joiner::show(ShowOptions {
        listen_host: "0.0.0.0".into(),
        announce: Some(([255, 255, 255, 255], DISCOVERY_PORT).into()),
        lifetime: Duration::from_secs(seconds),
        name: "Phone".into(),
        common_relay: link("PKM_TEST_COMMON_RELAY"),
        tries: dir.join("tries"),
        meeting: Some(open_meeting(ca())),
        service: None,
    })
    .expect("a code");
    settle(dir, &vault, &joiner);
}

/// Runs a join to its end, for a user who says yes.
fn settle(dir: &Path, vault: &Path, joiner: &Joiner) {
    let mut told = false;
    let result = thread::scope(|scope| {
        let running = scope.spawn(|| joiner.run());
        while !running.is_finished() {
            if let JoinStatus::Waiting {
                code,
                invite,
                relays,
                ..
            } = joiner.status()
                && !told
                && relays.iter().all(|relay| relay.state != "connecting")
            {
                told = true;
                secret_file(dir.join("qr"), &qr(&invite));
                secret_file(dir.join("invite"), &invite);
                secret_file(dir.join("code"), &code);
            }
            if let JoinStatus::Confirm { way, confirmed, .. } = joiner.status()
                && !confirmed
            {
                println!("confirm {way:?}");
                // Time to put the other device to sleep in between.
                if let Some(wait) = env::var_os("PKM_TEST_CONFIRM_AFTER") {
                    let wait = wait.to_str().and_then(|text| text.parse().ok());
                    thread::sleep(Duration::from_secs(wait.expect("seconds")));
                }
                joiner.answer(true);
            }
            thread::sleep(Duration::from_millis(50));
        }
        running.join().expect("the search")
    });
    match result {
        Ok(admitted) => {
            let vault = Vault::open(vault).expect("a vault");
            let synced = admitted
                .settle(&dir.join("state"), &vault)
                .expect("a home for the device")
                .synced;
            println!("joined synced={synced}");
        }
        Err(problem) => println!(
            "failed {}",
            serde_json::to_string(&problem).expect("a problem")
        ),
    }
}
