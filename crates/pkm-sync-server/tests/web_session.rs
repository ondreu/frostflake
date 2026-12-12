//! Web-session devices (web server mode) over real HTTP: an absolute lease,
//! expiry, restrictions, read-only sessions, self removal, epoch wraps at
//! approval, and `rotation_due`.

use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use pkm_sync::{EpochPublish, KeyEpoch, VaultId, WrappedKey};
use pkm_sync_keys::signing::DeviceSigningKey;
use pkm_sync_server::{
    api::{Server, router},
    store::Store,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use ureq::Agent;

const START: u64 = 1_800_000_000;

struct Harness {
    _root: TempDir,
    server: Arc<Server>,
    base: String,
    task: tokio::task::JoinHandle<()>,
    vault: VaultId,
    member: String,
    member_token: String,
    clock: Arc<AtomicU64>,
}

impl Harness {
    async fn new() -> Self {
        Self::with_clock(true).await
    }

    async fn with_clock(fake: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let clock = Arc::new(AtomicU64::new(START));
        if fake {
            let read = clock.clone();
            store.set_clock(Arc::new(move || read.load(Ordering::SeqCst)));
        }
        let code = store.ensure_setup_code().unwrap().unwrap();
        let server = Server::new(store, Vec::new());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let base = format!("http://{addr}");
        let owner = DeviceSigningKey::from_bytes([0x21; 32]);
        let member_signer = DeviceSigningKey::from_bytes([0x31; 32]);
        let member_device = pkm_sync::DeviceId::from_bytes([0xD1; 16]);
        let genesis = owner.sign_create(
            &owner.public_hex(),
            member_device,
            &member_signer.public_hex(),
            &"aa".repeat(32),
        );
        let (status, body) = call(
            "POST",
            &format!("{base}/v1/setup"),
            None,
            Some(json!({"setup_code": code, "device_name": "Phone", "chain": genesis})),
        );
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        let value = json(&body);
        Self {
            _root: root,
            server,
            base,
            task,
            vault: value["vault_id"].as_str().unwrap().parse().unwrap(),
            member: value["device_id"].as_str().unwrap().to_owned(),
            member_token: value["token"].as_str().unwrap().to_owned(),
            clock,
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}/v1/vaults/{}{path}", self.base, self.vault)
    }

    fn advance(&self, seconds: u64) {
        self.clock.fetch_add(seconds, Ordering::SeqCst);
    }

    /// A pairing slot with the two joiner frames the server requires before
    /// approval; the frames' content does not matter to the server.
    fn slot(&self) -> String {
        let (status, body) = call(
            "POST",
            &self.url("/pairing"),
            Some(&self.member_token),
            Some(json!({})),
        );
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        let slot = json(&body)["slot"].as_str().unwrap().to_owned();
        let url = format!("{}/v1/pairing/{slot}/messages", self.base);
        let (status, body) = call("POST", &url, None, Some(json!({"data": "AQ=="})));
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        let secret = json(&body)["joiner_secret"].as_str().unwrap().to_owned();
        let (status, body) = call_with(
            "POST",
            &url,
            None,
            &[("x-pairing-secret", &secret)],
            Some(json!({"data": "Ag=="})),
        );
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        slot
    }

    /// Approves a new pairing with `extra` merged into the request body.
    fn approve_with(&self, token: &str, extra: Value) -> (u16, Value) {
        let slot = self.slot();
        let mut body = json!({"device_name": "Browser", "device_public": "cd".repeat(32)});
        if extra["kind"] == "web-session" {
            let signer = DeviceSigningKey::from_bytes([0x41; 32]);
            body["signing_public"] = json!(signer.public_hex());
        }
        for (key, value) in extra.as_object().unwrap() {
            body[key] = value.clone();
        }
        let (status, response) = call(
            "POST",
            &format!("{}/v1/pairing/{slot}/approve", self.base),
            Some(token),
            Some(body),
        );
        let value = serde_json::from_slice(&response).unwrap_or(Value::Null);
        // Free the vault's single slot for the next approval.
        let _ = call(
            "DELETE",
            &format!("{}/v1/pairing/{slot}", self.base),
            Some(&self.member_token),
            None,
        );
        (status, value)
    }

    /// A web session with `lease` seconds: (device id, token, expires_at).
    fn session(&self, lease: u64, read_only: bool) -> (String, String, u64) {
        let (status, value) = self.approve_with(
            &self.member_token,
            json!({"kind": "web-session", "lease_seconds": lease, "read_only": read_only}),
        );
        assert_eq!(status, 200, "{value}");
        (
            value["device_id"].as_str().unwrap().to_owned(),
            value["token"].as_str().unwrap().to_owned(),
            value["expires_at"].as_u64().unwrap(),
        )
    }

    fn devices(&self) -> Vec<Value> {
        let (status, body) = call("GET", &self.url("/devices"), Some(&self.member_token), None);
        assert_eq!(status, 200);
        json(&body)["devices"].as_array().unwrap().clone()
    }

    fn rotation_due(&self) -> bool {
        let (status, body) = call("GET", &self.url("/epochs"), Some(&self.member_token), None);
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        json(&body)["rotation_due"].as_bool().unwrap()
    }

    fn publish(&self, epoch: KeyEpoch, parent: Option<KeyEpoch>, devices: &[&str]) -> u16 {
        let wraps: Vec<WrappedKey> = devices
            .iter()
            .map(|device| WrappedKey {
                device: device.parse().unwrap(),
                sealed: "AQID".into(),
            })
            .collect();
        let signer = DeviceSigningKey::from_bytes([0x31; 32]);
        let digest = pkm_sync::chain::wraps_digest_of(&wraps, None);
        let publisher = signer.public_hex();
        let body = EpochPublish {
            epoch,
            parent,
            wraps,
            recovery: None,
            vault: self.vault,
            wraps_digest: digest.clone(),
            signature: signer
                .sign_epoch_publication(self.vault, epoch, parent, &digest, &publisher),
            publisher,
        };
        call(
            "POST",
            &self.url("/epochs"),
            Some(&self.member_token),
            Some(serde_json::to_value(body).unwrap()),
        )
        .0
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

fn call(method: &str, url: &str, token: Option<&str>, body: Option<Value>) -> (u16, Vec<u8>) {
    call_with(method, url, token, &[], body)
}

fn call_with(
    method: &str,
    url: &str,
    token: Option<&str>,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> (u16, Vec<u8>) {
    let mut request = ureq::http::Request::builder().method(method).uri(url);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let body = body
        .map(|value| serde_json::to_vec(&value).unwrap())
        .unwrap_or_default();
    if !body.is_empty() {
        request = request.header("Content-Type", "application/json");
    }
    let mut response = agent().run(request.body(body).unwrap()).unwrap();
    let status = response.status().as_u16();
    (status, response.body_mut().read_to_vec().unwrap())
}

fn json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap()
}

fn error_code(body: &[u8]) -> String {
    json(body)["error"].as_str().unwrap_or_default().to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_reads_until_its_lease_ends_then_gets_session_expired() {
    let h = Harness::new().await;
    let (device, token, expires_at) = h.session(60, false);
    assert_eq!(expires_at, START + 60);
    let (status, _) = call("GET", &h.url("/heads"), Some(&token), None);
    assert_eq!(status, 200);
    let listed = h.devices();
    let entry = listed.iter().find(|item| item["device"] == device).unwrap();
    assert_eq!(entry["kind"], "web-session");
    assert_eq!(entry["state"], "active");
    assert_eq!(entry["expires_at"], START + 60);

    h.advance(60);
    let (status, body) = call("GET", &h.url("/heads"), Some(&token), None);
    assert_eq!(status, 401);
    assert_eq!(error_code(&body), "session_expired");
    let listed = h.devices();
    let entry = listed.iter().find(|item| item["device"] == device).unwrap();
    assert_eq!(entry["state"], "expired");
    assert_eq!(entry["ended_at"], START + 60);
    // A durable device has no lease.
    let (status, _) = call("GET", &h.url("/heads"), Some(&h.member_token), None);
    assert_eq!(status, 200);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn leases_and_kinds_are_validated() {
    let h = Harness::new().await;
    for (extra, code) in [
        (
            json!({"kind": "web-session", "lease_seconds": 0}),
            "invalid_lease",
        ),
        (
            json!({"kind": "web-session", "lease_seconds": 28_801}),
            "invalid_lease",
        ),
        (json!({"kind": "web-session"}), "invalid_lease"),
        (
            json!({"kind": "device", "lease_seconds": 60}),
            "invalid_lease",
        ),
        (json!({"lease_seconds": 60}), "invalid_lease"),
        (json!({"kind": "guest"}), "invalid_kind"),
        (json!({"read_only": true}), "invalid_kind"),
    ] {
        let (status, value) = h.approve_with(&h.member_token, extra.clone());
        assert_eq!(status, 400, "{extra}: {value}");
        assert_eq!(value["error"], code, "{extra}");
    }
    let (status, value) = h.approve_with(
        &h.member_token,
        json!({"kind": "web-session", "lease_seconds": 28_800}),
    );
    assert_eq!(status, 200, "{value}");
    assert_eq!(value["expires_at"], START + 28_800);
    let (status, value) = h.approve_with(&h.member_token, json!({}));
    assert_eq!(status, 400, "{value}");
    assert_eq!(value["error"], "invalid_wraps");
    let (status, value) = h.approve_with(&h.member_token, durable_add());
    assert_eq!(status, 200, "{value}");
    assert!(value["expires_at"].is_null());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_cannot_administer_the_vault_but_can_remove_itself() {
    let h = Harness::new().await;
    let (device, token, _) = h.session(600, false);
    let forbidden = [
        ("POST", h.url("/pairing"), Some(json!({}))),
        ("GET", h.url("/devices"), None),
        ("GET", h.url("/devices/wrapping-keys"), None),
        (
            "POST",
            h.url("/epochs"),
            Some(json!({"epoch": "01".repeat(16), "parent": null, "wraps": []})),
        ),
        ("DELETE", h.url(&format!("/devices/{}", h.member)), None),
    ];
    for (method, url, body) in forbidden {
        let (status, response) = call(method, &url, Some(&token), body);
        assert_eq!(status, 403, "{method} {url}");
        assert_eq!(
            error_code(&response),
            "forbidden_for_session",
            "{method} {url}"
        );
    }
    // Approving a pairing is a member's act too.
    let (status, value) = h.approve_with(&token, json!({}));
    assert_eq!(status, 403, "{value}");
    assert_eq!(value["error"], "forbidden_for_session");
    // The member still exists, and reading and syncing stay allowed.
    for path in ["/heads", "/changes?after=0", "/epochs"] {
        let (status, _) = call("GET", &h.url(path), Some(&token), None);
        assert_eq!(status, 200, "{path}");
    }
    let session_signer = DeviceSigningKey::from_bytes([0x41; 32]);
    let signature = session_signer.sign_wrapping_registration(
        h.vault,
        device.parse().unwrap(),
        &"ef".repeat(32),
    );
    let (status, _) = call(
        "PUT",
        &h.url("/devices/self/wrapping-key"),
        Some(&token),
        Some(json!({"public": "ef".repeat(32), "signature": signature})),
    );
    assert_eq!(status, 204);
    // Removing itself by its own id is allowed.
    let (status, _) = call(
        "DELETE",
        &h.url(&format!("/devices/{device}")),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    let (status, _) = call("GET", &h.url("/heads"), Some(&token), None);
    assert_eq!(status, 404);
    let (status, _) = call("GET", &h.url("/heads"), Some(&h.member_token), None);
    assert_eq!(status, 200);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_only_session_reads_but_cannot_push_or_upload() {
    let h = Harness::new().await;
    let (_, token, _) = h.session(600, true);
    let (status, _) = call("GET", &h.url("/heads"), Some(&token), None);
    assert_eq!(status, 200);
    let (status, body) = call(
        "POST",
        &h.url("/versions"),
        Some(&token),
        Some(json!({"versions": []})),
    );
    assert_eq!(status, 403);
    assert_eq!(error_code(&body), "read_only");
    let blob = "00".repeat(32);
    let mut request = ureq::http::Request::builder()
        .method("PUT")
        .uri(h.url(&format!("/blobs/{blob}")))
        .header("Authorization", format!("Bearer {token}"));
    request = request.header("Content-Type", "application/octet-stream");
    let mut response = agent().run(request.body(vec![1u8, 2, 3]).unwrap()).unwrap();
    assert_eq!(response.status().as_u16(), 403);
    assert_eq!(
        error_code(&response.body_mut().read_to_vec().unwrap()),
        "read_only"
    );
    // A read-write session is not refused for being a session.
    let (_, writer, _) = h.session(600, false);
    let (status, body) = call(
        "POST",
        &h.url("/versions"),
        Some(&writer),
        Some(json!({"versions": []})),
    );
    assert_ne!(status, 403, "{}", String::from_utf8_lossy(&body));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_devices_self_ends_the_session() {
    let h = Harness::new().await;
    let (device, token, _) = h.session(600, false);
    h.advance(5);
    let (status, _) = call("DELETE", &h.url("/devices/self"), Some(&token), None);
    assert_eq!(status, 204);
    let (status, body) = call("GET", &h.url("/heads"), Some(&token), None);
    assert_eq!(status, 404);
    assert_eq!(error_code(&body), "not_found");
    assert!(h.devices().iter().all(|item| item["device"] != device));
    let (status, _) = call("DELETE", &h.url("/devices/self"), Some(&token), None);
    assert_eq!(status, 404);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approval_after_a_rotation_carries_one_wrap_per_epoch() {
    let h = Harness::new().await;
    let epoch = KeyEpoch::from_bytes([3; 16]);
    assert_eq!(h.publish(epoch, None, &[&h.member]), 200);
    let (status, value) = h.approve_with(&h.member_token, json!({}));
    assert_eq!(status, 400, "{value}");
    assert_eq!(value["error"], "invalid_wraps");
    let wrong = KeyEpoch::from_bytes([4; 16]);
    for wraps in [
        json!([{"epoch": wrong.to_string(), "sealed": "AQID"}]),
        json!([
            {"epoch": epoch.to_string(), "sealed": "AQID"},
            {"epoch": epoch.to_string(), "sealed": "AQID"}
        ]),
        json!([{"epoch": epoch.to_string(), "sealed": "not base64!"}]),
    ] {
        let (status, value) = h.approve_with(
            &h.member_token,
            json!({"kind": "web-session", "lease_seconds": 60, "wraps": wraps}),
        );
        assert_eq!(status, 400, "{value}");
        assert_eq!(value["error"], "invalid_wraps");
    }
    let (status, value) = h.approve_with(
        &h.member_token,
        json!({"kind": "web-session", "lease_seconds": 60,
               "wraps": [{"epoch": epoch.to_string(), "sealed": "c2Vzc2lvbg=="}]}),
    );
    assert_eq!(status, 200, "{value}");
    let token = value["token"].as_str().unwrap();
    let (status, body) = call("GET", &h.url("/epochs"), Some(token), None);
    assert_eq!(status, 200);
    let epochs = json(&body)["epochs"].as_array().unwrap().clone();
    assert_eq!(epochs.len(), 1);
    assert_eq!(epochs[0]["epoch"], epoch.to_string());
    assert_eq!(epochs[0]["wrapped"], "c2Vzc2lvbg==");
}

/// A durable approval body carrying the member's signed Add op.
fn durable_add() -> Value {
    let owner = DeviceSigningKey::from_bytes([0x21; 32]);
    let genesis = owner.sign_create(
        &owner.public_hex(),
        pkm_sync::DeviceId::from_bytes([0xD1; 16]),
        &DeviceSigningKey::from_bytes([0x31; 32]).public_hex(),
        &"aa".repeat(32),
    );
    let member = DeviceSigningKey::from_bytes([0x31; 32]);
    let joiner = DeviceSigningKey::from_bytes([0x33; 32]);
    let op = member.sign_add(
        vec![genesis.id()],
        pkm_sync::DeviceId::from_bytes([0xD3; 16]),
        &joiner.public_hex(),
        &"cd".repeat(32),
    );
    json!({"chain_add": op, "signing_public": joiner.public_hex()})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rotation_is_due_while_an_ended_device_holds_the_current_key() {
    let h = Harness::new().await;
    // This test is about when rotation is due, not the publish interval.
    h.server.set_epoch_min_interval(Duration::ZERO);
    assert!(!h.rotation_due());
    let (session, _, _) = h.session(60, false);
    assert!(!h.rotation_due());
    h.advance(61);
    // At the root epoch every device ever paired holds the key.
    assert!(h.rotation_due());

    // An expired session is neither a wrap target nor required.
    let (status, body) = call(
        "GET",
        &h.url("/devices/wrapping-keys"),
        Some(&h.member_token),
        None,
    );
    assert_eq!(status, 200);
    let targets = json(&body)["devices"].as_array().unwrap().clone();
    assert!(
        targets
            .iter()
            .all(|item| item["device"] != session.as_str())
    );
    let first = KeyEpoch::from_bytes([5; 16]);
    assert_eq!(h.publish(first, None, &[&h.member, &session]), 400);
    assert_eq!(h.publish(first, None, &[&h.member]), 200);
    assert!(!h.rotation_due());

    // A device wrapped in the current epoch that is then removed: due again.
    let (status, value) = h.approve_with(
        &h.member_token,
        json!({"wraps": [{"epoch": first.to_string(), "sealed": "AQID"}], "chain_add": durable_add()["chain_add"], "signing_public": durable_add()["signing_public"]}),
    );
    assert_eq!(status, 200, "{value}");
    let laptop = value["device_id"].as_str().unwrap().to_owned();
    assert!(!h.rotation_due());
    let (status, _) = call(
        "DELETE",
        &h.url(&format!("/devices/{laptop}")),
        Some(&h.member_token),
        None,
    );
    assert_eq!(status, 204);
    assert!(h.rotation_due());
    // The laptop is still a chain member (revoking its token is not a
    // signed Remove), so the next publication wraps it too.
    let second = KeyEpoch::from_bytes([6; 16]);
    assert_eq!(h.publish(second, Some(first), &[&h.member, &laptop]), 200);
    assert!(!h.rotation_due());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_long_poll_ends_with_its_lease() {
    let h = Harness::with_clock(false).await;
    let (_, token, _) = h.session(2, false);
    let started = Instant::now();
    let url = h.url("/changes?after=0&wait=25");
    let (status, _) = tokio::task::spawn_blocking(move || call("GET", &url, Some(&token), None))
        .await
        .unwrap();
    let waited = started.elapsed();
    assert!(waited < Duration::from_secs(4), "waited {waited:?}");
    assert!(status == 200 || status == 401, "{status}");
}
