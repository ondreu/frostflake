//! A command-line sync client for testing on synthetic vaults.
//!
//!   pkm-sync-client new-key KEY_FILE
//!   pkm-sync-client kit-key KIT_FILE [--passphrase-file PRIVATE_FILE] [--expect-fingerprint HEX]
//! Passphrases are read from a 0600 file or from piped stdin, never from
//! an argument, so they cannot appear in argv, logs or status. KIT_FILE
//! holds the 24 recovery words in plaintext (mode 0600).
//!   pkm-sync-client claim --state DIR --server URL --code CODE --name NAME [--ca-file PEM]
//!   pkm-sync-client join ADDRESS CODE NAME [--state DIR] [--ca-file PEM]
//!   pkm-sync-client rotate --state DIR --server URL --vault-id ID
//!       --token-file FILE --key-file FILE [--ca-file PEM]
//!   pkm-sync-client add-session --state DIR --server URL --vault-id ID
//!       --token-file FILE --key-file FILE [--ca-file PEM]
//!       [--lease-seconds N] [--read-only yes] [--bootstrap-file FILE]
//!   pkm-sync-client remove-device --server URL --vault-id ID
//!       --token-file FILE --device ID [--ca-file PEM]
//!   pkm-sync-client VAULT --state DIR --server URL --vault-id ID
//!       --token-file FILE --key-file FILE --device NAME [--ca-file PEM] [--max-file-mb N] [--watch SECONDS]
//!
//! Each round prints one JSON line with what it did. KEY_FILE holds the
//! vault key as 64 hex digits and TOKEN_FILE the device token; both must be
//! private (mode 0600 on Unix). A `--ca-file` PEM is added to the public
//! roots for a private CA; when it is absent, `SSL_CERT_FILE` is used.

use std::{
    path::{Path, PathBuf},
    process::ExitCode,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use futures_executor::block_on;
use pkm_mesh::RecoveryKit;
use pkm_sync::{
    KeyRing, VaultId, VaultKey,
    engine::{Engine, StateStore},
};
use pkm_sync_keys::history_guard::DeviceHistory;
use pkm_sync_native::{
    FileStateStore, VaultReplica,
    config::{parse_key, read_private},
    http_transport,
};
use pkm_vault_fs::Vault;

fn usage() -> ExitCode {
    eprintln!(
        "usage: pkm-sync-client new-key KEY_FILE\n       \
         pkm-sync-client kit-key KIT_FILE\n       \
         pkm-sync-client join ADDRESS CODE NAME [--ca-file PEM]\n       \
         pkm-sync-client rotate --state DIR --server URL --vault-id ID \
         --token-file FILE --key-file FILE [--ca-file PEM]\n       \
         pkm-sync-client add-session --state DIR --server URL --vault-id ID --token-file FILE \
         --key-file FILE [--ca-file PEM] [--lease-seconds N] [--read-only yes] [--bootstrap-file FILE]\n       \
         pkm-sync-client remove-device --server URL --vault-id ID --token-file FILE --device ID [--ca-file PEM]\n       \
         pkm-sync-client VAULT --state DIR --server URL --vault-id ID --token-file FILE \
         --key-file FILE --device NAME [--ca-file PEM] [--max-file-mb N] [--watch SECONDS]"
    );
    ExitCode::from(2)
}

fn new_key(path: &Path) -> Result<(), String> {
    let key = VaultKey::generate().map_err(|error| error.to_string())?;
    let text: String = key.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options
        .open(path)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    std::io::Write::write_all(&mut file, format!("{text}\n").as_bytes())
        .map_err(|error| error.to_string())
}

/// Reads a public fingerprint used to check the restored kit. It is not a
/// secret, but like the passphrase file it is never a secret-bearing flag.
fn expected_fingerprint(arguments: &[String]) -> Option<String> {
    for (position, value) in arguments.iter().enumerate() {
        if let Some(value) = value.strip_prefix("--expect-fingerprint=") {
            return Some(value.to_owned());
        }
        if value == "--expect-fingerprint" {
            return arguments.get(position + 1).cloned();
        }
    }
    None
}

/// Reads a kit passphrase only from a 0600 file or piped stdin. It is never
/// accepted as a flag value, so it cannot appear in argv, logs or status.
fn kit_passphrase(arguments: &mut Vec<String>) -> Result<String, String> {
    let file = if let Some(position) = arguments
        .iter()
        .position(|value| value == "--passphrase-file" || value.starts_with("--passphrase-file="))
    {
        let equals = arguments[position]
            .strip_prefix("--passphrase-file=")
            .map(str::to_owned);
        let path = if let Some(value) = equals {
            arguments.remove(position);
            value
        } else {
            if position + 1 >= arguments.len() {
                return Err("--passphrase-file needs a file".into());
            }
            let path = arguments.remove(position + 1);
            arguments.remove(position);
            path
        };
        Some(PathBuf::from(path))
    } else {
        std::env::var_os("PKM_KIT_PASSPHRASE_FILE").map(PathBuf::from)
    };
    if let Some(path) = file {
        return read_private(&path);
    }
    if !std::io::IsTerminal::is_terminal(&std::io::stdin()) {
        let mut line = String::new();
        std::io::BufRead::read_line(&mut std::io::BufReader::new(std::io::stdin()), &mut line)
            .map_err(|error| error.to_string())?;
        return Ok(line.trim_end_matches(['\r', '\n']).to_owned());
    }
    Ok(String::new())
}

struct Options {
    vault: PathBuf,
    state: PathBuf,
    server: String,
    vault_id: VaultId,
    token: String,
    key: VaultKey,
    device: String,
    device_id: pkm_sync::DeviceId,
    ca_pem: Option<Vec<u8>>,
    max_file_bytes: Option<u64>,
    watch: Option<Duration>,
    /// Explicit user confirmation of a restored server (`true` only).
    confirm_restore: bool,
}

fn options(arguments: &[String]) -> Result<Options, String> {
    let (vault, rest) = arguments.split_first().ok_or("missing VAULT")?;
    let mut values = std::collections::BTreeMap::new();
    let mut rest = rest.iter();
    while let Some(flag) = rest.next() {
        let value = rest.next().ok_or(format!("{flag} needs a value"))?;
        values.insert(flag.as_str(), value.clone());
    }
    let mut take = |flag: &str| values.remove(flag).ok_or(format!("missing {flag}"));
    let options = Options {
        vault: vault.into(),
        state: take("--state")?.into(),
        server: take("--server")?,
        vault_id: take("--vault-id")?
            .parse()
            .map_err(|_| "invalid --vault-id")?,
        token: read_private(Path::new(&take("--token-file")?))?,
        key: parse_key(&read_private(Path::new(&take("--key-file")?))?)?,
        device: take("--device")?,
        device_id: take("--device-id")?
            .parse::<pkm_sync::DeviceId>()
            .map_err(|_| "invalid --device-id")?,
        ca_pem: pkm_sync_native::ca_pem_from_path(
            values.remove("--ca-file").as_deref().map(Path::new),
        )?,
        max_file_bytes: match values.remove("--max-file-mb") {
            None => Some(pkm_sync_native::DEFAULT_MAX_FILE_BYTES),
            Some(text) => match text.parse::<u64>().map_err(|_| "invalid --max-file-mb")? {
                0 => None,
                mebibytes => Some(
                    mebibytes
                        .checked_mul(1 << 20)
                        .ok_or("invalid --max-file-mb")?,
                ),
            },
        },
        watch: match values.remove("--watch") {
            Some(seconds) => Some(Duration::from_secs_f64(
                seconds.parse().map_err(|_| "invalid --watch")?,
            )),
            None => None,
        },
        confirm_restore: values
            .remove("--confirm-restore")
            .is_some_and(|value| value == "true"),
    };
    if let Some(flag) = values.keys().next() {
        return Err(format!("unknown option {flag}"));
    }
    Ok(options)
}

struct RotateOptions {
    state: PathBuf,
    server: String,
    vault_id: VaultId,
    token: String,
    key: VaultKey,
    ca_pem: Option<Vec<u8>>,
    device_id: pkm_sync::DeviceId,
}

fn rotate_options(arguments: &[String]) -> Result<RotateOptions, String> {
    let mut values = std::collections::BTreeMap::new();
    let mut rest = arguments.iter();
    while let Some(flag) = rest.next() {
        let value = rest.next().ok_or(format!("{flag} needs a value"))?;
        values.insert(flag.as_str(), value.clone());
    }
    let mut take = |flag: &str| values.remove(flag).ok_or(format!("missing {flag}"));
    let state: PathBuf = take("--state")?.into();
    let server: String = take("--server")?;
    let vault_id: VaultId = take("--vault-id")?
        .parse()
        .map_err(|_| "invalid --vault-id")?;
    let token: String = read_private(Path::new(&take("--token-file")?))?;
    let key: VaultKey = parse_key(&read_private(Path::new(&take("--key-file")?))?)?;
    let device_id: pkm_sync::DeviceId = take("--device-id")?
        .parse()
        .map_err(|_| "invalid --device-id")?;
    drop(take);
    let ca_pem =
        pkm_sync_native::ca_pem_from_path(values.remove("--ca-file").as_deref().map(Path::new))?;
    let options = RotateOptions {
        state,
        server,
        vault_id,
        token,
        key,
        ca_pem,
        device_id,
    };
    if let Some(flag) = values.keys().next() {
        return Err(format!("unknown option {flag}"));
    }
    Ok(options)
}

fn load_trust(
    transport: &pkm_sync_native::HttpTransport,
    state: &FileStateStore,
) -> Option<pkm_sync_native::PinnedTrust> {
    let stored = state.load_trust().ok().flatten()?;
    let chain = block_on(transport.chain()).ok()?;
    if chain.ops.is_empty() {
        return Some(stored);
    }
    match stored.advance_chain(&chain.ops) {
        Ok(next) => {
            let _ = state.save_trust(&next);
            Some(next)
        }
        Err(_) => Some(stored),
    }
}

fn rotate_main(arguments: &[String]) -> ExitCode {
    let options = match rotate_options(arguments) {
        Ok(options) => options,
        Err(message) => {
            eprintln!("pkm-sync-client: {message}");
            return usage();
        }
    };
    let state = match FileStateStore::open_owned(&options.state) {
        Ok(state) => state,
        Err(error) => {
            eprintln!("pkm-sync-client: {}: {error}", options.state.display());
            return ExitCode::FAILURE;
        }
    };
    let wrapping = match state.wrapping_key() {
        Ok(key) => key,
        Err(error) => {
            eprintln!("pkm-sync-client: {error}");
            return ExitCode::FAILURE;
        }
    };
    let transport = match http_transport(
        &options.server,
        options.vault_id,
        &options.token,
        options.ca_pem.as_deref(),
    ) {
        Ok(transport) => transport,
        Err(message) => {
            eprintln!("pkm-sync-client: {message}");
            return ExitCode::FAILURE;
        }
    };
    let signing = match state.signing_key() {
        Ok(key) => key,
        Err(error) => {
            eprintln!("pkm-sync-client: {error}");
            return ExitCode::FAILURE;
        }
    };
    let trust = load_trust(&transport, &state);
    let result = match &trust {
        Some(trust) => futures_executor::block_on(pkm_sync_native::rotation::rotate_fresh(
            &transport,
            options.vault_id,
            options.device_id,
            &wrapping,
            &signing,
            trust,
            options.key,
            &state,
            None,
        )),
        _ => Err(pkm_sync::engine::SyncError::State(
            "this device has no pinned key chain; claim or pair it first".into(),
        )),
    };
    match result {
        Ok(report) => {
            println!(
                "{{\"epoch\":\"{}\",\"rotated\":{},\"skipped\":{},\"done\":{}}}",
                report.epoch, report.rotated, report.skipped, report.done
            );
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("pkm-sync-client: rotation failed: {error}");
            ExitCode::FAILURE
        }
    }
}

fn flags(arguments: &[String]) -> Result<std::collections::BTreeMap<String, String>, String> {
    let mut values = std::collections::BTreeMap::new();
    let mut rest = arguments.iter();
    while let Some(flag) = rest.next() {
        let value = rest.next().ok_or(format!("{flag} needs a value"))?;
        values.insert(flag.clone(), value.clone());
    }
    Ok(values)
}

fn join_main(arguments: &[String]) -> Result<(), String> {
    let mut positional = Vec::new();
    let mut ca_path = None;
    let mut state_path = None;
    let mut rest = arguments.iter();
    while let Some(argument) = rest.next() {
        if argument == "--ca-file" {
            ca_path = Some(PathBuf::from(rest.next().ok_or("--ca-file needs a value")?));
        } else if argument == "--state" {
            state_path = Some(PathBuf::from(rest.next().ok_or("--state needs a value")?));
        } else if argument.starts_with("--") {
            return Err(format!("unknown option {argument}"));
        } else {
            positional.push(argument.clone());
        }
    }
    if positional.len() != 3 {
        return Err("join needs ADDRESS CODE NAME".into());
    }
    let ca = pkm_sync_native::ca_pem_from_path(ca_path.as_deref())?;
    let credentials = pkm_sync_native::setup::join_with_ca(
        &positional[0],
        &positional[1],
        &positional[2],
        ca.as_deref(),
    )
    .map_err(|error| error.to_string())?;
    if let Some(dir) = &state_path {
        let state = FileStateStore::open_owned(dir).map_err(|error| error.to_string())?;
        state
            .save_wrapping_key(&credentials.wrapping_key)
            .map_err(|error| error.to_string())?;
        state
            .save_signing_key(&credentials.signing_key)
            .map_err(|error| error.to_string())?;
        if let Some(trust) = &credentials.trust {
            state.save_trust(trust).map_err(|error| error.to_string())?;
        }
        write_private(&dir.join("token"), credentials.token.as_bytes())?;
        let key_hex: String = credentials
            .key
            .as_bytes()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        write_private(&dir.join("key"), format!("{key_hex}\n").as_bytes())?;
    }
    let key: String = credentials
        .key
        .as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    println!("server={}", credentials.server);
    println!("vault_id={}", credentials.vault_id);
    if let Some(id) = credentials.device_id {
        println!("device_id={id}");
    }
    println!("token={}", credentials.token);
    println!("key={key}");
    Ok(())
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
        .open(path)
        .and_then(|mut file| file.write_all(bytes))
        .map_err(|error| format!("{}: {error}", path.display()))
}

/// Claims a fresh vault as its first device: generates a recovery kit,
/// signs the genesis op, and stores the device state under --state.
/// Prints the kit words once (`kit=...`); scripts capture them.
fn claim_main(arguments: &[String]) -> Result<(), String> {
    let mut values = flags(arguments)?;
    let mut take = |flag: &str| values.remove(flag).ok_or_else(|| format!("missing {flag}"));
    let state_dir = PathBuf::from(take("--state")?);
    let server = take("--server")?;
    let code = take("--code")?;
    let name = take("--name")?;
    let ca =
        pkm_sync_native::ca_pem_from_path(values.remove("--ca-file").as_deref().map(Path::new))?;
    if let Some(flag) = values.keys().next() {
        return Err(format!("unknown option {flag}"));
    }
    let kit = RecoveryKit::generate();
    let credentials =
        pkm_sync_native::setup::first_device_with_ca(&server, &code, &name, &kit, ca.as_deref())
            .map_err(|error| error.to_string())?;
    let state = FileStateStore::open_owned(&state_dir).map_err(|error| error.to_string())?;
    state
        .save_wrapping_key(&credentials.wrapping_key)
        .map_err(|error| error.to_string())?;
    state
        .save_signing_key(&credentials.signing_key)
        .map_err(|error| error.to_string())?;
    if let Some(trust) = &credentials.trust {
        state.save_trust(trust).map_err(|error| error.to_string())?;
    }
    write_private(&state_dir.join("token"), credentials.token.as_bytes())?;
    let key_hex: String = credentials
        .key
        .as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    write_private(&state_dir.join("key"), format!("{key_hex}\n").as_bytes())?;
    println!("server={}", credentials.server);
    println!("vault_id={}", credentials.vault_id);
    if let Some(id) = credentials.device_id {
        println!("device_id={id}");
    }
    println!("token={}", credentials.token);
    println!("key={key_hex}");
    println!("kit={}", kit.words().join(" "));
    Ok(())
}

/// Approves one joiner as a member, as the phone does: opens a slot,
/// prints `code=` and `join_url=`, waits for a request, and approves it —
/// a web session with the lease/bootstrap given, a durable device
/// otherwise — then prints `approved name=...`. For tests on synthetic
/// vaults; `pair-device` is the same flow without lease options.
fn add_session_main(arguments: &[String]) -> Result<(), String> {
    use std::io::Write as _;
    let mut values = flags(arguments)?;
    let mut take = |flag: &str| values.remove(flag).ok_or(format!("missing {flag}"));
    let state = FileStateStore::open_owned(Path::new(&take("--state")?))
        .map_err(|error| error.to_string())?;
    let server = take("--server")?;
    let vault: VaultId = take("--vault-id")?
        .parse()
        .map_err(|_| "invalid --vault-id")?;
    let token = read_private(Path::new(&take("--token-file")?))?;
    let key = parse_key(&read_private(Path::new(&take("--key-file")?))?)?;
    let ca =
        pkm_sync_native::ca_pem_from_path(values.remove("--ca-file").as_deref().map(Path::new))?;
    let lease_seconds = values
        .remove("--lease-seconds")
        .map(|text| text.parse::<u64>().map_err(|_| "invalid --lease-seconds"))
        .transpose()?;
    let read_only = match values.remove("--read-only").as_deref() {
        None | Some("no") => false,
        Some("yes") => true,
        Some(_) => return Err("--read-only takes yes or no".into()),
    };
    let bootstrap = values
        .remove("--bootstrap-file")
        .map(|path| std::fs::read_to_string(&path).map_err(|error| format!("{path}: {error}")))
        .transpose()?;
    let device_id: pkm_sync::DeviceId = values
        .remove("--device-id")
        .ok_or("missing --device-id")?
        .parse()
        .map_err(|_| "invalid --device-id")?;
    if let Some(flag) = values.keys().next() {
        return Err(format!("unknown option {flag}"));
    }
    let wrapping = state.wrapping_key().map_err(|error| error.to_string())?;
    let transport = http_transport(&server, vault, &token, ca.as_deref())?;
    let signing = state.signing_key().map_err(|error| error.to_string())?;
    let signature = signing.sign_wrapping_registration(vault, device_id, &wrapping.public_hex());
    let reg = block_on(transport.register_wrapping(&wrapping.public_hex(), &signature));
    reg.map_err(|error| error.to_string())?;
    let trust = state
        .load_trust()
        .map_err(|error| error.to_string())?
        .ok_or("this device has no pinned key chain; claim or pair it first")?;
    let (host, offer) = pkm_sync_native::setup::open_pairing(
        &server,
        vault,
        &token,
        &key,
        pkm_sync_native::setup::HostKeys {
            wrapping: Some(wrapping),
            signing,
            trust,
        },
        ca.as_deref(),
    )
    .map_err(|error| error.to_string())?;
    let mut out = std::io::stdout();
    let _ = writeln!(out, "code={}", offer.code);
    let _ = writeln!(out, "join_url={}", offer.join_url);
    let _ = out.flush();
    let mut answered = false;
    loop {
        match host.status() {
            pkm_sync_native::setup::MemberStatus::Approve { name, session, .. } if !answered => {
                answered = true;
                let _ = writeln!(out, "request name={name} session={session}");
                let _ = out.flush();
                host.answer_with(
                    true,
                    pkm_sync_native::setup::SessionApproval {
                        lease_seconds,
                        read_only,
                        bootstrap: bootstrap.clone(),
                    },
                );
            }
            pkm_sync_native::setup::MemberStatus::Added { name } => {
                let _ = writeln!(out, "approved name={name}");
                let _ = out.flush();
                return Ok(());
            }
            pkm_sync_native::setup::MemberStatus::Failed { code, reason } => {
                return Err(format!("{code}: {reason}"));
            }
            pkm_sync_native::setup::MemberStatus::Ended => {
                return Err("the pairing ended without a session".into());
            }
            _ => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

fn remove_device_main(arguments: &[String]) -> Result<(), String> {
    let mut values = flags(arguments)?;
    let mut take = |flag: &str| values.remove(flag).ok_or(format!("missing {flag}"));
    let server = take("--server")?;
    let vault: VaultId = take("--vault-id")?
        .parse()
        .map_err(|_| "invalid --vault-id")?;
    let token = read_private(Path::new(&take("--token-file")?))?;
    let device = take("--device")?.parse().map_err(|_| "invalid --device")?;
    let ca =
        pkm_sync_native::ca_pem_from_path(values.remove("--ca-file").as_deref().map(Path::new))?;
    pkm_sync_native::setup::revoke_with_ca(&server, vault, &token, device, ca.as_deref())
        .map_err(|error| error.to_string())
}

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if let Some((command, rest)) = arguments.split_first()
        && (command == "add-session" || command == "remove-device")
    {
        let result = if command == "add-session" {
            add_session_main(rest)
        } else {
            remove_device_main(rest)
        };
        return match result {
            Ok(()) => ExitCode::SUCCESS,
            Err(message) => {
                eprintln!("pkm-sync-client: {message}");
                ExitCode::FAILURE
            }
        };
    }
    if let Some((command, rest)) = arguments.split_first()
        && command == "rotate"
    {
        return rotate_main(rest);
    }
    if let Some((command, rest)) = arguments.split_first()
        && command == "claim"
    {
        return match claim_main(rest) {
            Ok(()) => ExitCode::SUCCESS,
            Err(message) => {
                eprintln!("pkm-sync-client: {message}");
                ExitCode::FAILURE
            }
        };
    }
    if let Some((command, rest)) = arguments.split_first()
        && command == "join"
    {
        return match join_main(rest) {
            Ok(()) => ExitCode::SUCCESS,
            Err(message) => {
                eprintln!("pkm-sync-client: {message}");
                ExitCode::FAILURE
            }
        };
    }
    if let [command, path] = arguments.as_slice()
        && command == "new-key"
    {
        return match new_key(Path::new(path)) {
            Ok(()) => ExitCode::SUCCESS,
            Err(message) => {
                eprintln!("pkm-sync-client: {message}");
                ExitCode::FAILURE
            }
        };
    }
    if let [command, path, rest @ ..] = arguments.as_slice()
        && command == "kit-key"
        && rest.iter().enumerate().all(|(index, value)| {
            value == "--passphrase-file"
                || value.starts_with("--passphrase-file=")
                || value == "--expect-fingerprint"
                || value.starts_with("--expect-fingerprint=")
                || (index > 0
                    && (rest[index - 1] == "--passphrase-file"
                        || rest[index - 1] == "--expect-fingerprint"))
        })
    {
        let mut args = arguments.clone();
        let passphrase = match kit_passphrase(&mut args) {
            Ok(passphrase) => passphrase,
            Err(message) => {
                eprintln!("pkm-sync-client: {message}");
                return ExitCode::FAILURE;
            }
        };
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) => {
                eprintln!("pkm-sync-client: {path}: {error}");
                return ExitCode::FAILURE;
            }
        };
        let words = text.lines().nth(1).unwrap_or("").trim();
        let expected = expected_fingerprint(&arguments);
        let plain = RecoveryKit::from_words(words).ok().filter(|kit| {
            // The words alone are enough for a vault whose passphrase is
            // only another way in; one from before has other keys.
            passphrase.is_empty()
                || expected.as_deref().is_some_and(|expected| {
                    kit.recovery_public("")[..16].eq_ignore_ascii_case(expected.trim())
                })
        });
        let kit = match plain {
            Some(kit) => Ok(kit),
            None => RecoveryKit::from_words_with_passphrase(words, &passphrase),
        };
        let kit = match kit {
            Ok(kit) => kit,
            Err(_) => {
                eprintln!("pkm-sync-client: invalid recovery words or passphrase");
                return ExitCode::FAILURE;
            }
        };
        // An expected public fingerprint (the first 16 hex digits of the
        // kit's recovery key, as saved with the vault) is the verifier: a
        // wrong passphrase or wrong words give the same quiet refusal.
        if let Some(expected) = expected {
            let actual = &kit.recovery_public("")[..16];
            if !actual.eq_ignore_ascii_case(expected.trim()) {
                eprintln!("pkm-sync-client: invalid recovery words or passphrase");
                return ExitCode::FAILURE;
            }
        }
        let key: String = kit
            .server_content_key("")
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        println!("{key}");
        return ExitCode::SUCCESS;
    }
    let options = match options(&arguments) {
        Ok(options) => options,
        Err(message) => {
            eprintln!("pkm-sync-client: {message}");
            return usage();
        }
    };
    let vault = match Vault::open(&options.vault) {
        Ok(vault) => vault,
        Err(error) => {
            eprintln!("pkm-sync-client: {error}");
            return ExitCode::FAILURE;
        }
    };
    let state = match FileStateStore::open_owned(&options.state) {
        Ok(state) => state,
        Err(error) => {
            eprintln!("pkm-sync-client: {}: {error}", options.state.display());
            return ExitCode::FAILURE;
        }
    };
    let transport = match http_transport(
        &options.server,
        options.vault_id,
        &options.token,
        options.ca_pem.as_deref(),
    ) {
        Ok(transport) => transport,
        Err(message) => {
            eprintln!("pkm-sync-client: {message}");
            return ExitCode::FAILURE;
        }
    };
    let replica = VaultReplica::new(&vault, options.max_file_bytes);
    let mut keys = KeyRing::single(options.key.clone());
    let wrapping = match state.wrapping_key() {
        Ok(key) => key,
        Err(error) => {
            eprintln!("pkm-sync-client: {error}");
            return ExitCode::FAILURE;
        }
    };
    let signing = match state.signing_key() {
        Ok(key) => key,
        Err(error) => {
            eprintln!("pkm-sync-client: {error}");
            return ExitCode::FAILURE;
        }
    };
    let signature = signing.sign_wrapping_registration(
        options.vault_id,
        options.device_id,
        &wrapping.public_hex(),
    );
    let reg = block_on(transport.register_wrapping(&wrapping.public_hex(), &signature));
    if let Err(error) = reg {
        eprintln!("pkm-sync-client: wrapping key registration: {error}");
    }
    if let Ok(epochs) = block_on(transport.epochs()) {
        let trust = load_trust(&transport, &state);
        let result = match &trust {
            Some(trust) => pkm_sync_native::wrapping::keyring_from_epochs(
                &wrapping,
                options.key.clone(),
                &epochs,
                trust,
                options.vault_id,
                options.device_id,
            ),
            _ => Err(pkm_sync::engine::SyncError::State(
                "this device has no pinned key chain; claim or pair it first".into(),
            )),
        };
        match result {
            Ok(next) => keys = next,
            Err(error) => eprintln!("pkm-sync-client: keyring: {error}"),
        }
    }
    loop {
        let trust = load_trust(&transport, &state);
        // A restored server stays refused until the operator explicitly
        // confirms. Only sync state is written here; note bytes are not.
        if options.confirm_restore
            && let Some(pinned) = block_on(state.load())
                .ok()
                .flatten()
                .and_then(|now| now.history_checkpoint)
        {
            let served = block_on(transport.checkpoints()).unwrap_or_default();
            if let Some(newest) = served.iter().max_by_key(|checkpoint| checkpoint.sequence)
                && newest.sequence < pinned.sequence
            {
                let notice = pkm_sync::engine::RestoreNotice {
                    code: "checkpoint_replay".into(),
                    old_sequence: pinned.sequence,
                    new_sequence: newest.sequence,
                };
                let confirmed = match &trust {
                    Some(trust) if !trust.members().is_empty() => {
                        let guard = DeviceHistory::new(trust, Some(&signing));
                        block_on(pkm_sync::engine::confirm_restore(
                            options.vault_id,
                            &transport,
                            &state,
                            &notice,
                            &guard,
                        ))
                    }
                    _ => block_on(pkm_sync::engine::confirm_restore(
                        options.vault_id,
                        &transport,
                        &state,
                        &notice,
                        &pkm_sync::engine::NoGuard,
                    )),
                };
                if let Err(error) = confirmed {
                    println!("{}", serde_json::json!({ "error": error.to_string() }));
                    return ExitCode::FAILURE;
                }
            }
        }
        let engine = Engine {
            vault: options.vault_id,
            keys: &keys,
            device: options.device.clone(),
            device_id: Some(options.device_id),
            now_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |elapsed| elapsed.as_millis() as u64),
            transport: &transport,
            replica: &replica,
            store: &state,
            lazy: None,
        };
        let result = match &trust {
            Some(trust) if !trust.members().is_empty() => {
                let guard = DeviceHistory::new(trust, Some(&signing));
                block_on(engine.sync_with(&guard))
            }
            _ => block_on(engine.sync()),
        };
        if let Some(trust) = &trust
            && let Ok(Some(now)) = block_on(state.load())
            && let Some(pin) = now.history_checkpoint
        {
            let mut next = trust.clone();
            next.checkpoint = Some(pin);
            let _ = state.save_trust(&next);
        }
        let line = match &result {
            Ok(report) => serde_json::json!({
                "pulled": report.pulled,
                "pushed": report.pushed,
                "merged": report.merged,
                "conflicts": report.conflicts,
                "renamed": report.renamed,
                "converged": report.converged,
                "rewound": report.rewound,
                "skipped": report.skipped,
            }),
            Err(error @ pkm_sync::engine::SyncError::RestoreRequired(notice)) => {
                serde_json::json!({
                    "error": error.to_string(),
                    "restore_notice": notice,
                })
            }
            Err(error) => serde_json::json!({ "error": error.to_string() }),
        };
        println!("{line}");
        match options.watch {
            Some(interval) => std::thread::sleep(interval),
            None => {
                return if result.is_ok() {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                };
            }
        }
    }
}
