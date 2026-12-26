//! A relay on this machine with its own certificate, for the desktop check
//! (scripts/desktop_mesh_two_apps.mjs), which has no Docker or Caddy.
//!
//! `local_relay DIR` writes `DIR/link` and `DIR/ca.pem` (private files) and
//! runs until it is killed. `local_relay DIR open` takes everyone, as the
//! project's relay does; its link has zeros for a token.

use std::{fs, io::Write, net::Ipv4Addr, path::Path};

use iroh_relay::server::{
    CertConfig, RelayUrls, Server, TlsConfig, testing::self_signed_tls_certs_and_config,
};

fn write(path: &Path, text: &str) {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path).unwrap();
    file.write_all(text.as_bytes()).unwrap();
}

fn pem(der: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::from("-----BEGIN CERTIFICATE-----\n");
    for line in der.chunks(48) {
        for chunk in line.chunks(3) {
            let mut bytes = [0u8; 4];
            bytes[1..=chunk.len()].copy_from_slice(chunk);
            let bits = u32::from_be_bytes(bytes);
            for index in 0..4 {
                text.push(if index <= chunk.len() {
                    TABLE[(bits >> (18 - 6 * index) & 63) as usize] as char
                } else {
                    '='
                });
            }
        }
        text.push('\n');
    }
    text + "-----END CERTIFICATE-----\n"
}

fn main() {
    let dir = std::env::args().nth(1).expect("usage: local_relay DIR");
    let dir = Path::new(&dir);
    let open = std::env::args().nth(2).as_deref() == Some("open");
    let token = if open {
        "0".repeat(64)
    } else {
        pkm_relay::new_token(dir).unwrap()
    };
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(async {
        let (certs, server_config) = self_signed_tls_certs_and_config();
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let host = listener.local_addr().unwrap().to_string();
        let plain = (Ipv4Addr::LOCALHOST, 0).into();
        let url = format!("https://{host}/");
        let mut config = if open {
            pkm_relay::open_config(plain, &url).unwrap()
        } else {
            pkm_relay::config(plain, &url, token.clone()).unwrap()
        };
        if open {
            // A browser test sends the project's name here as well.
            let urls =
                [url, "https://relay.frostflake.dev/".into()].map(|url| url.parse().unwrap());
            config.relay.as_mut().unwrap().relay_urls = Some(RelayUrls::new(urls).unwrap());
        }
        config.relay.as_mut().unwrap().tls = Some(
            TlsConfig::from_https_listener(listener, CertConfig::Manual { server_config }).unwrap(),
        );
        let _server = Server::spawn(config).await.unwrap();
        let ca: String = certs.iter().map(|cert| pem(cert)).collect();
        write(&dir.join("ca.pem"), &ca);
        write(&dir.join("link"), &pkm_relay::link(&host, &token));
        std::future::pending::<()>().await;
    });
}
