//! Oversized bodies on the JSON endpoints over real HTTP: each must be
//! refused by its body limit (413) instead of being read unboundedly.

use std::{net::SocketAddr, sync::Arc, time::Duration};

use pkm_sync_server::{
    api::{PairingConfig, Server, router},
    store::Store,
};
use tempfile::TempDir;
use ureq::Agent;

struct Harness {
    _root: TempDir,
    base: String,
    server: Arc<Server>,
    task: tokio::task::JoinHandle<()>,
    token: String,
    vault: String,
}

impl Harness {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let vault = store.create_vault().unwrap();
        let signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31; 32]);
        let (_device, token) = store
            .add_device(
                vault,
                "Member",
                pkm_sync::DeviceId::from_bytes([0xD1; 16]),
                &signer.public_hex(),
                &"aa".repeat(32),
            )
            .unwrap();
        let vault = vault.to_string();
        let server =
            Server::with_pairing_config(store, Vec::new(), Vec::new(), PairingConfig::default());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        Self {
            base: format!("http://{addr}"),
            _root: root,
            server,
            task,
            token,
            vault,
        }
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.server.stop_waiting();
        self.task.abort();
    }
}

fn agent() -> Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(30)))
        .build()
        .new_agent()
}

fn post_raw(url: &str, token: Option<&str>, body: Vec<u8>) -> u16 {
    let mut request = ureq::http::Request::builder().method("POST").uri(url);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    request = request.header("Content-Type", "application/json");
    let request = request.body(body).unwrap();
    let mut response = agent().run(request).unwrap();
    let status = response.status().as_u16();
    let _ = response.body_mut().read_to_vec();
    status
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn oversized_bodies_are_refused_by_the_limit() {
    let h = Harness::new().await;
    // 128 KiB of padding inside an otherwise well-formed setup body: past
    // the 64 KiB small-JSON limit, so the extractor refuses it (413)
    // before the handler runs. Without the layer Axum's 2 MiB default
    // would accept it and the handler would answer on the merits.
    let padded = format!(
        r#"{{"setup_code":"x","device_name":"{}"}}"#,
        "n".repeat(128 << 10)
    );
    assert_eq!(
        post_raw(&format!("{}/v1/setup", h.base), None, padded.into_bytes()),
        413,
        "setup body past the limit must be refused"
    );

    // The epochs publish body carries raw Bytes: past the 1 MiB JSON limit
    // it must be refused (413), not read into a String first.
    let big_epoch = vec![b'x'; (1 << 20) + 16];
    assert_eq!(
        post_raw(
            &format!("{}/v1/vaults/{}/epochs", h.base, h.vault),
            Some(&h.token),
            big_epoch
        ),
        413,
        "epoch publish body past the limit must be refused"
    );

    // And the pairing message body: past the small-JSON limit (413).
    let big_message = format!(r#"{{"data":"{}"}}"#, "A".repeat(128 << 10));
    assert_eq!(
        post_raw(
            &format!("{}/v1/pairing/nosuchslot/messages", h.base),
            None,
            big_message.into_bytes()
        ),
        413,
        "pairing message body past the limit must be refused"
    );

    // The server is still serving ordinary requests afterwards.
    let request = ureq::http::Request::builder()
        .method("GET")
        .uri(format!("{}/v1/about", h.base))
        .body(Vec::<u8>::new())
        .unwrap();
    let response = agent().run(request).unwrap();
    assert_eq!(response.status().as_u16(), 200);
}
