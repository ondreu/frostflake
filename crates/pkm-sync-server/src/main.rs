//! `pkm-sync-server STATE COMMAND`: administers and serves a sync store.
//!
//! Commands:
//!   create-vault                    prints a new vault id
//!   add-device VAULT NAME           prints a device id and its token, once
//!   revoke-device DEVICE
//!   serve ADDRESS [--allowed-host HOST]...
//!
//! STATE is a private directory (mode 0700 on Unix) on the server's disk.

use std::{net::SocketAddr, path::PathBuf, process::ExitCode};

use pkm_sync::{DeviceId, VaultId};
use pkm_sync_server::{
    api::{Server, router},
    store::Store,
};

fn usage() -> ExitCode {
    eprintln!(
        "usage: pkm-sync-server STATE create-vault\n       \
         pkm-sync-server STATE add-device VAULT NAME\n       \
         pkm-sync-server STATE revoke-device DEVICE\n       \
         pkm-sync-server STATE serve ADDRESS [--allowed-host HOST]..."
    );
    ExitCode::from(2)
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
        ("add-device", [vault, name]) => match vault.parse::<VaultId>() {
            Ok(vault) => store.add_device(vault, name).map(|(device, token)| {
                println!("device {device}");
                println!("token {token}");
            }),
            Err(_) => return usage(),
        },
        ("revoke-device", [device]) => match device.parse::<DeviceId>() {
            Ok(device) => store.revoke_device(device),
            Err(_) => return usage(),
        },
        ("serve", [address, options @ ..]) => {
            let Ok(address) = address.parse::<SocketAddr>() else {
                return usage();
            };
            let mut hosts = Vec::new();
            let mut options = options.iter();
            while let Some(option) = options.next() {
                match (option.as_str(), options.next()) {
                    ("--allowed-host", Some(host)) => hosts.push(host.clone()),
                    _ => return usage(),
                }
            }
            return serve(Server::new(store, hosts), address).await;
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
        listener.local_addr().map_or(address, |bound| bound)
    );
    // Ctrl-C, or SIGTERM from systemd or a container runtime.
    let shutdown = async {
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
    };
    match axum::serve(listener, router(server))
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
