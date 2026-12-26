//! The relay as a program (Dockerfile.relay, deploy/relay/).
//!
//! ```text
//! pkm-relay DIR serve HOST LISTEN   runs it; HOST is the public name
//! pkm-relay DIR serve-open HOST LISTEN [ORIGIN…]
//!                                   the same for every device, with limits
//!                                   (the project's relay; behind a tunnel);
//!                                   with ORIGIN, such as
//!                                   https://app.example.com, web pages from
//!                                   elsewhere are turned away
//! pkm-relay DIR link                prints the link for the devices
//! pkm-relay DIR new-token           replaces the token (then restart it)
//! ```
//!
//! `DIR` holds the token, made on the first start, and the name it was last
//! started with. Only `link` shows the token.

use std::{path::Path, process::ExitCode};

/// The open relay's memory limit reads this count.
#[global_allocator]
static MEMORY: pkm_relay::Counted = pkm_relay::Counted;

const USAGE: &str =
    "usage: pkm-relay DIR serve HOST LISTEN | serve-open HOST LISTEN [ORIGIN…] | link | new-token";

const HOST_FILE: &str = "host";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args.iter().map(String::as_str).collect::<Vec<_>>()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("pkm-relay: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(args: &[&str]) -> Result<(), String> {
    let stored = |dir: &str| {
        pkm_relay::read_token(Path::new(dir)).map_err(|error| format!("{dir}: {error}"))
    };
    let make =
        |dir: &str| pkm_relay::new_token(Path::new(dir)).map_err(|error| format!("{dir}: {error}"));
    match args {
        [dir, "serve", host, listen] => {
            let listen = listen
                .parse()
                .map_err(|_| "LISTEN is an address such as 0.0.0.0:3340")?;
            let token = match stored(dir)? {
                Some(token) => token,
                None => make(dir)?,
            };
            // Devices must use the exact name the relay signs for, so `link`
            // takes it from here instead of asking again.
            std::fs::write(Path::new(dir).join(HOST_FILE), host)
                .map_err(|error| format!("{dir}: {error}"))?;
            serve(host, async |url| {
                pkm_relay::start(listen, url, Some(token)).await
            })
        }
        [_, "serve-open", host, listen, origins @ ..] => {
            let listen = listen
                .parse()
                .map_err(|_| "LISTEN is an address such as 0.0.0.0:3340")?;
            // As a browser sends it, or it would never match.
            if origins.iter().any(|origin| {
                let name = origin.split_once("://").map(|(_, name)| name);
                name.is_none_or(|name| name.is_empty() || name.contains('/'))
            }) {
                return Err("ORIGIN is an address such as https://app.example.com".into());
            }
            let origins = origins.iter().map(|origin| origin.to_lowercase()).collect();
            serve(host, async |url| {
                pkm_relay::start_open(listen, url, pkm_relay::OPEN, origins).await
            })
        }
        [dir, "link"] => {
            let token = stored(dir)?.ok_or("no token yet; start the relay first")?;
            let host = std::fs::read_to_string(Path::new(dir).join(HOST_FILE))
                .map_err(|_| "no address yet; start the relay first")?;
            println!("{}", pkm_relay::link(&host, &token));
            Ok(())
        }
        [dir, "new-token"] => {
            make(dir)?;
            println!("New token made. Restart the relay, then give every device the new link.");
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}

fn serve(
    host: &str,
    start: impl AsyncFnOnce(&str) -> Result<iroh_relay::server::Server, String>,
) -> Result<(), String> {
    let runtime = tokio::runtime::Runtime::new().map_err(|error| error.to_string())?;
    runtime.block_on(async {
        let server = start(&format!("https://{host}/")).await?;
        println!("pkm-relay: serving https://{host}/");
        stopped().await;
        server.shutdown().await.map_err(|error| error.to_string())
    })
}

/// Waits to be told to stop. As a container's first process it must listen
/// for SIGTERM itself, or `docker stop` waits ten seconds and kills it.
async fn stopped() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = terminate.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
