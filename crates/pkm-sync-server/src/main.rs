//! `pkm-sync-server STATE COMMAND`: administers and serves a sync store.
//!
//! Commands:
//!   create-vault                    prints a new vault id
//!   setup-code                      prints the one-time first-device code
//!   add-device VAULT NAME [--token-file FILE]
//!                                   prints a device id and its token, once;
//!                                   with --token-file the token goes to a new
//!                                   private file (mode 0600) instead
//!   revoke-device DEVICE
//!   serve ADDRESS [--allowed-host HOST]... [--allowed-origin ORIGIN]...
//!                 [--trusted-proxy IP]...
//!                                   (also PKM_SYNC_ALLOWED_HOSTS and
//!                                   PKM_SYNC_ALLOWED_ORIGINS, comma-separated);
//!                                   an origin is a web app's scheme, host, and
//!                                   port, such as https://app.example.com;
//!                                   a trusted proxy is the address of a reverse
//!                                   proxy, such as Caddy on this machine, whose
//!                                   X-Forwarded-For and X-Forwarded-Proto
//!                                   headers are believed; other peers' are ignored
//!
//! STATE is a private directory (mode 0700 on Unix) on the server's disk.

use std::{
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    process::ExitCode,
};

use pkm_sync::{DeviceId, VaultId};
use pkm_sync_server::{
    api::{PairingConfig, Server, router},
    store::{Store, StoreError},
};

fn usage() -> ExitCode {
    eprintln!(
        "usage: pkm-sync-server STATE create-vault\n       \
         pkm-sync-server STATE setup-code\n       \
         pkm-sync-server STATE add-device VAULT NAME [--token-file FILE]\n       \
         pkm-sync-server STATE revoke-device DEVICE\n       \
         pkm-sync-server STATE serve ADDRESS [--allowed-host HOST]... [--allowed-origin ORIGIN]... [--trusted-proxy IP]..."
    );
    ExitCode::from(2)
}

/// A new file only the owner can read, for a token.
fn new_private_file(path: &std::path::Path) -> Result<std::fs::File, String> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
        .open(path)
        .map_err(|error| format!("{}: {error}", path.display()))
}

fn private_state(path: &PathBuf) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|error| format!("{}: {error}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(path)
            .map_err(|error| format!("{}: {error}", path.display()))?
            .permissions()
            .mode();
        if mode & 0o077 != 0 {
            return Err(format!(
                "{} must not be accessible to other users (chmod 700)",
                path.display()
            ));
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [state, command, rest @ ..] = arguments.as_slice() else {
        return usage();
    };
    let state = PathBuf::from(state);
    if let Err(message) = private_state(&state) {
        eprintln!("pkm-sync-server: {message}");
        return ExitCode::FAILURE;
    }
    let store = match Store::open(&state) {
        Ok(store) => store,
        Err(error) => {
            eprintln!("pkm-sync-server: {error}");
            return ExitCode::FAILURE;
        }
    };
    let result = match (command.as_str(), rest) {
        ("create-vault", []) => store.create_vault().map(|vault| println!("{vault}")),
        ("setup-code", []) => match store.setup_code() {
            Ok(Some(code)) => {
                println!("{code}");
                Ok(())
            }
            Ok(None) => match store.ensure_setup_code() {
                Ok(Some(code)) => {
                    println!("{code}");
                    Ok(())
                }
                Ok(None) => {
                    eprintln!(
                        "pkm-sync-server: this server is already set up; add devices from the app"
                    );
                    return ExitCode::FAILURE;
                }
                Err(error) => Err(error),
            },
            Err(error) => Err(error),
        },
        ("add-device", [vault, name, options @ ..]) => {
            let token_file = match options {
                [] => None,
                [flag, path] if flag == "--token-file" => Some(PathBuf::from(path)),
                _ => return usage(),
            };
            let Ok(vault) = vault.parse::<VaultId>() else {
                return usage();
            };
            // Create the file first, so a bad path adds no device.
            let file = match token_file.as_deref().map(new_private_file).transpose() {
                Ok(file) => file,
                Err(message) => {
                    eprintln!("pkm-sync-server: {message}");
                    return ExitCode::FAILURE;
                }
            };
            store.add_device(vault, name).and_then(|(device, token)| {
                println!("device {device}");
                match file {
                    Some(mut file) => {
                        use std::io::Write;
                        file.write_all(format!("{token}\n").as_bytes())?;
                        file.sync_all()?;
                    }
                    None => println!("token {token}"),
                }
                Ok(())
            })
        }
        ("revoke-device", [device]) => match device.parse::<DeviceId>() {
            Ok(device) => match store.revoke_device(device) {
                Err(StoreError::NotFound) => {
                    eprintln!("pkm-sync-server: no such device");
                    return ExitCode::FAILURE;
                }
                result => result,
            },
            Err(_) => return usage(),
        },
        ("serve", [address, options @ ..]) => {
            let Ok(address) = address.parse::<SocketAddr>() else {
                return usage();
            };
            // PKM_SYNC_ALLOWED_HOSTS (comma-separated) suits containers.
            let list = |name: &str| -> Vec<String> {
                std::env::var(name)
                    .unwrap_or_default()
                    .split(',')
                    .map(str::trim)
                    .filter(|item| !item.is_empty())
                    .map(String::from)
                    .collect()
            };
            let mut hosts = list("PKM_SYNC_ALLOWED_HOSTS");
            let mut origins = list("PKM_SYNC_ALLOWED_ORIGINS");
            let mut proxies = Vec::new();
            let mut options = options.iter();
            while let Some(option) = options.next() {
                match (option.as_str(), options.next()) {
                    ("--allowed-host", Some(host)) => hosts.push(host.clone()),
                    ("--allowed-origin", Some(origin)) => origins.push(origin.clone()),
                    ("--trusted-proxy", Some(proxy)) => match proxy.parse::<IpAddr>() {
                        Ok(proxy) => proxies.push(proxy),
                        Err(_) => return usage(),
                    },
                    _ => return usage(),
                }
            }
            if let Err(error) = store.ensure_setup_code() {
                eprintln!("pkm-sync-server: setup code: {error}");
                return ExitCode::FAILURE;
            }
            let server =
                Server::with_proxies(store, hosts, origins, proxies, PairingConfig::default());
            return serve(server, address).await;
        }
        _ => return usage(),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("pkm-sync-server: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn serve(server: std::sync::Arc<Server>, address: SocketAddr) -> ExitCode {
    let listener = match tokio::net::TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("pkm-sync-server: cannot listen on {address}: {error}");
            return ExitCode::FAILURE;
        }
    };
    eprintln!(
        "pkm-sync-server: listening on {}",
        listener.local_addr().unwrap_or(address)
    );
    // Ctrl-C, or SIGTERM from systemd or a container runtime.
    let stopping = server.clone();
    let shutdown = async move {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};
            match signal(SignalKind::terminate()) {
                Ok(mut terminate) => {
                    tokio::select! {
                        _ = tokio::signal::ctrl_c() => {}
                        _ = terminate.recv() => {}
                    }
                }
                Err(_) => {
                    let _ = tokio::signal::ctrl_c().await;
                }
            }
        }
        #[cfg(not(unix))]
        let _ = tokio::signal::ctrl_c().await;
        stopping.stop_waiting();
    };
    match axum::serve(
        listener,
        router(server).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown)
    .await
    {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("pkm-sync-server: {error}");
            ExitCode::FAILURE
        }
    }
}
