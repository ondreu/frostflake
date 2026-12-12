//! The epoch endpoints over real HTTP: publish and list. The store-level
//! tie and access cases are in `epochs.rs`.

use std::{net::SocketAddr, sync::Arc, time::Duration};

use pkm_sync::{DeviceId, EpochPublish, EpochPublishResult, KeyEpoch, VaultId, WrappedKey};
use pkm_sync_keys::signing::DeviceSigningKey;

fn owner() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x21; 32])
}
fn signer1() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x31; 32])
}
fn signer2() -> DeviceSigningKey {
    DeviceSigningKey::from_bytes([0x32; 32])
}
fn device1() -> DeviceId {
    DeviceId::from_bytes([0xD1; 16])
}
fn device2() -> DeviceId {
    DeviceId::from_bytes([0xD2; 16])
}

fn signed(
    vault: VaultId,
    signer: &DeviceSigningKey,
    epoch: KeyEpoch,
    parent: Option<KeyEpoch>,
    wraps: Vec<WrappedKey>,
) -> EpochPublish {
    let digest = pkm_sync::chain::wraps_digest_of(&wraps, None);
    let publisher = signer.public_hex();
    EpochPublish {
        epoch,
        parent,
        wraps,
        recovery: None,
        vault,
        wraps_digest: digest.clone(),
        signature: signer.sign_epoch_publication(vault, epoch, parent, &digest, &publisher),
        publisher,
    }
}
use pkm_sync_server::{
    api::{Server, router},
    store::Store,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use ureq::Agent;

struct Harness {
    _root: TempDir,
    server: Arc<Server>,
    base: String,
    task: tokio::task::JoinHandle<()>,
    vault: VaultId,
    first: String,
    first_token: String,
    second: String,
}

impl Harness {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let code = store.ensure_setup_code().unwrap().unwrap();
        let server = Server::new(store, Vec::new());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let base = format!("http://{addr}");
        let genesis = owner().sign_create(
            &owner().public_hex(),
            device1(),
            &signer1().public_hex(),
            &"aa".repeat(32),
        );
        let (status, body) = call(
            &agent(),
            "POST",
            &format!("{base}/v1/setup"),
            None,
            Some(json!({"setup_code": code, "device_name": "Laptop", "chain": genesis})),
        );
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        let value = json(&body);
        let vault: VaultId = value["vault_id"].as_str().unwrap().parse().unwrap();
        let first = value["device_id"].as_str().unwrap().to_owned();
        let first_token = value["token"].as_str().unwrap().to_owned();
        assert_eq!(first, device1().to_string());
        let (second_id, _) = server
            .store()
            .add_device(
                vault,
                "Phone",
                device2(),
                &signer2().public_hex(),
                &"bb".repeat(32),
            )
            .unwrap();
        let add = signer1().sign_add(
            vec![genesis.id()],
            device2(),
            &signer2().public_hex(),
            &"bb".repeat(32),
        );
        server.store().append_chain_op(vault, &add).unwrap();
        Self {
            _root: root,
            server,
            base,
            task,
            vault,
            first,
            first_token,
            second: second_id.to_string(),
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
        .timeout_global(Some(Duration::from_secs(10)))
        .build()
        .new_agent()
}

fn call(
    agent: &Agent,
    method: &str,
    url: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (u16, Vec<u8>) {
    let mut request = ureq::http::Request::builder().method(method).uri(url);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let body = body
        .map(|value| serde_json::to_vec(&value).unwrap())
        .unwrap_or_default();
    if !body.is_empty() {
        request = request.header("Content-Type", "application/json");
    }
    let mut response = agent.run(request.body(body).unwrap()).unwrap();
    let status = response.status().as_u16();
    (status, response.body_mut().read_to_vec().unwrap())
}

fn json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn epoch_endpoints_publish_and_list_over_http() {
    let h = Harness::new().await;
    let epoch = KeyEpoch::from_bytes([7; 16]);
    let body = signed(
        h.vault,
        &signer1(),
        epoch,
        None,
        vec![
            WrappedKey {
                device: h.first.parse().unwrap(),
                sealed: "AQID".into(),
            },
            WrappedKey {
                device: h.second.parse().unwrap(),
                sealed: "BAUG".into(),
            },
        ],
    );
    let (status, bytes) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{}/epochs", h.base, h.vault),
        Some(&h.first_token),
        Some(serde_json::to_value(body).unwrap()),
    );
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&bytes));
    assert_eq!(
        json(&bytes),
        serde_json::to_value(EpochPublishResult::Accepted { epoch }).unwrap()
    );
    let (status, bytes) = call(
        &agent(),
        "GET",
        &format!("{}/v1/vaults/{}/epochs", h.base, h.vault),
        Some(&h.first_token),
        None,
    );
    assert_eq!(status, 200);
    let listed = json(&bytes);
    assert_eq!(listed["epochs"].as_array().unwrap().len(), 1);
    assert_eq!(listed["epochs"][0]["epoch"], epoch.to_string());
    assert!(listed["epochs"][0]["wrapped"].is_string());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_device_registers_its_wrapping_public_key_over_http() {
    let h = Harness::new().await;
    let public = "cd".repeat(32);
    let signature = signer1().sign_wrapping_registration(h.vault, device1(), &public);
    let (status, bytes) = call(
        &agent(),
        "PUT",
        &format!("{}/v1/vaults/{}/devices/self/wrapping-key", h.base, h.vault),
        Some(&h.first_token),
        Some(json!({ "public": public, "signature": signature })),
    );
    assert_eq!(status, 204, "{}", String::from_utf8_lossy(&bytes));
    assert_eq!(
        h.server
            .store()
            .wrapping_public(h.vault, h.first.parse().unwrap())
            .unwrap(),
        Some(public)
    );
    let (status, _) = call(
        &agent(),
        "PUT",
        &format!("{}/v1/vaults/{}/devices/self/wrapping-key", h.base, h.vault),
        Some(&h.first_token),
        Some(json!({ "public": "short" })),
    );
    assert_eq!(status, 400);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_epoch_publish_is_rate_limited() {
    let h = Harness::new().await;
    let publish = |epoch: KeyEpoch| {
        signed(
            h.vault,
            &signer1(),
            epoch,
            None,
            vec![
                WrappedKey {
                    device: h.first.parse().unwrap(),
                    sealed: "AQID".into(),
                },
                WrappedKey {
                    device: h.second.parse().unwrap(),
                    sealed: "BAUG".into(),
                },
            ],
        )
    };
    let first = publish(KeyEpoch::from_bytes([13; 16]));
    let (status, bytes) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{}/epochs", h.base, h.vault),
        Some(&h.first_token),
        Some(serde_json::to_value(first).unwrap()),
    );
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&bytes));

    let second = publish(KeyEpoch::from_bytes([14; 16]));
    let (status, bytes) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{}/epochs", h.base, h.vault),
        Some(&h.first_token),
        Some(serde_json::to_value(second).unwrap()),
    );
    assert_eq!(status, 429, "{}", String::from_utf8_lossy(&bytes));
    assert_eq!(json(&bytes)["error"], "epoch_rate_limited");
}

/// A browser on an allowed origin can read the rate limit's `Retry-After`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_allowed_origin_may_read_retry_after() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    let vault = store.create_vault().unwrap();
    let server = Server::with_origins(store, Vec::new(), vec!["http://app.example".into()]);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
    let task = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let response = agent()
        .get(format!("http://{addr}/v1/vaults/{vault}/epochs"))
        .header("Origin", "http://app.example")
        .call()
        .unwrap();
    let headers = response.headers();
    assert_eq!(
        headers.get("access-control-allow-origin").unwrap(),
        "http://app.example"
    );
    let exposed = headers
        .get("access-control-expose-headers")
        .expect("no exposed headers")
        .to_str()
        .unwrap()
        .to_ascii_lowercase();
    assert!(exposed.split(',').any(|name| name.trim() == "retry-after"));
    server.stop_waiting();
    task.abort();
}
