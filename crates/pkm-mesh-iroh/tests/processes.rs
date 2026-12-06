//! Two `pkm-mesh-net` processes keeping two synthetic vaults in sync over
//! iroh: through the user's own relay knowing only the vault's members,
//! and directly at a given address with no relay.

use std::{
    fs,
    io::{BufRead, BufReader},
    net::Ipv4Addr,
    path::Path,
    process::{Child, Command, Stdio},
};

use iroh_relay::server::{
    CertConfig, QuicConfig, RelayConfig, RelayUrls, Server, ServerConfig, TlsConfig,
    testing::self_signed_tls_certs_and_config,
};
use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::state::MeshState;

const BIN: &str = env!("CARGO_BIN_EXE_pkm-mesh-net");

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for index in 0..4 {
            if index <= chunk.len() {
                out.push(TABLE[(n >> (18 - 6 * index) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// The user's own relay, and its certificate as a PEM file.
fn own_relay(runtime: &tokio::runtime::Runtime, folder: &Path) -> (Server, String, String) {
    runtime.block_on(async {
        let (certs, server_config) = self_signed_tls_certs_and_config();
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let tls =
            TlsConfig::from_https_listener(listener, CertConfig::Manual { server_config }).unwrap();
        let url = format!("https://{}", tls.https_bind_addr);
        let mut relay = RelayConfig::new((Ipv4Addr::LOCALHOST, 0));
        relay.tls = Some(tls);
        relay.relay_urls = Some(RelayUrls::new([url.parse().unwrap()]).unwrap());
        let mut config = ServerConfig::default();
        config.relay = Some(relay);
        config.quic = Some(QuicConfig::new((Ipv4Addr::LOCALHOST, 0)));
        let server = Server::spawn(config).await.unwrap();
        let mut pem = String::new();
        for cert in &certs {
            pem.push_str("-----BEGIN CERTIFICATE-----\n");
            for line in base64(cert).as_bytes().chunks(64) {
                pem.push_str(std::str::from_utf8(line).unwrap());
                pem.push('\n');
            }
            pem.push_str("-----END CERTIFICATE-----\n");
        }
        let ca = folder.join("relay-ca.pem");
        fs::write(&ca, pem).unwrap();
        (server, url, ca.to_str().unwrap().to_owned())
    })
}

struct Pair {
    states: [tempfile::TempDir; 2],
    vaults: [tempfile::TempDir; 2],
    keys: [String; 2],
}

/// Two paired devices with synthetic vaults (set up through the library,
/// as `pkm-mesh create`, `pair`, and `join` do).
fn pair() -> Pair {
    let states = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let vaults = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(states[0].path(), &root, "Desktop").unwrap();
    let mut b =
        MeshState::create_joining(states[1].path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    let keys = [a.device.member_key().hex(), b.device.member_key().hex()];
    Pair {
        states,
        vaults,
        keys,
    }
}

fn start(
    pair: &Pair,
    index: usize,
    extra: &[&str],
) -> (Child, Vec<String>, impl Iterator<Item = String> + use<>) {
    let mut child = Command::new(BIN)
        .args([
            "run",
            "--state",
            pair.states[index].path().to_str().unwrap(),
            "--vault",
            pair.vaults[index].path().to_str().unwrap(),
            "--bind",
            "127.0.0.1:0",
            "--interval",
            "1",
            "--allow-write",
        ])
        .args(extra)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap())
        .lines()
        .map(Result::unwrap);
    let mut addresses = Vec::new();
    for line in lines.by_ref() {
        if let Some(address) = line.strip_prefix("listening on ") {
            addresses.push(address.to_owned());
        } else if line.starts_with("reconciled") {
            break;
        }
    }
    (child, addresses, lines)
}

fn eventually(condition: impl Fn() -> bool) -> bool {
    let started = std::time::Instant::now();
    while started.elapsed().as_secs() < 30 {
        if condition() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    condition()
}

fn read(vault: &tempfile::TempDir, name: &str) -> Option<Vec<u8>> {
    fs::read(vault.path().join(name)).ok()
}

/// Drains a process's output so it never blocks on a full pipe.
fn drain(lines: impl Iterator<Item = String> + Send + 'static) {
    std::thread::spawn(move || lines.for_each(drop));
}

#[test]
fn two_processes_sync_through_the_users_own_relay_knowing_only_the_members() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let (_server, url, ca) = own_relay(&runtime, scratch.path());
    let pair = pair();
    let note = "\u{feff}# Plan\r\nreached through the relay\r\nno final newline";
    fs::write(pair.vaults[0].path().join("Plan.md"), note).unwrap();
    fs::write(pair.vaults[1].path().join("Ideas.md"), "from the laptop\n").unwrap();
    let relay = ["--relay", &url, "--relay-ca", &ca];
    let (mut a, _, a_lines) = start(&pair, 0, &relay);
    let (mut b, _, b_lines) = start(&pair, 1, &relay);
    drain(a_lines);
    drain(b_lines);
    let arrived = eventually(|| {
        read(&pair.vaults[1], "Plan.md").as_deref() == Some(note.as_bytes())
            && read(&pair.vaults[0], "Ideas.md").as_deref() == Some(b"from the laptop\n")
    });
    // An edit while both run.
    fs::write(
        pair.vaults[1].path().join("Plan.md"),
        note.replace("reached", "edited and reached"),
    )
    .unwrap();
    let edited = eventually(|| {
        read(&pair.vaults[0], "Plan.md")
            == Some(note.replace("reached", "edited and reached").into_bytes())
    });
    let _ = (a.kill(), b.kill(), a.wait(), b.wait());
    assert!(arrived && edited, "arrived {arrived}, edited {edited}");
}

#[test]
fn two_processes_sync_directly_at_a_given_address_without_a_relay() {
    let pair = pair();
    fs::write(pair.vaults[1].path().join("Plan.md"), "direct\n").unwrap();
    // B listens; A is told B's key and address.
    let (mut b, addresses, b_lines) = start(&pair, 1, &[]);
    drain(b_lines);
    let peer = format!("{}@{}", pair.keys[1], addresses[0]);
    let (mut a, _, a_lines) = start(&pair, 0, &["--peer", &peer]);
    drain(a_lines);
    let arrived = eventually(|| read(&pair.vaults[0], "Plan.md").as_deref() == Some(b"direct\n"));
    let _ = (a.kill(), b.kill(), a.wait(), b.wait());
    assert!(arrived);
}
