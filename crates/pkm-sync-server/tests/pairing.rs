//! Server-side setup and pairing over a real HTTP server, with two
//! in-process clients exchanging SPAKE2 frames through the server.

use std::{
    cell::Cell,
    fs,
    net::{IpAddr, SocketAddr},
    path::Path,
    process::Command,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use pkm_pairing::{Conn, JOINER, PairingSecrets, PakeError, accept_joiner, establish};
use pkm_sync_server::{
    api::{PairingConfig, Server, router},
    store::{SETUP_FILE, Store},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use ureq::Agent;

struct Harness {
    root: TempDir,
    base: String,
    setup_code: String,
    server: Arc<Server>,
    task: tokio::task::JoinHandle<()>,
    clock: Arc<AtomicU64>,
}

impl Harness {
    async fn new(pairing: PairingConfig) -> Self {
        Self::with_proxies(pairing, Vec::new()).await
    }

    async fn with_proxies(pairing: PairingConfig, proxies: Vec<IpAddr>) -> Self {
        Self::with_clock_and_proxies(pairing, proxies, false).await
    }

    /// A harness whose store clock can be advanced instead of sleeping.
    async fn with_clock(pairing: PairingConfig) -> Self {
        Self::with_clock_and_proxies(pairing, Vec::new(), true).await
    }

    async fn with_clock_and_proxies(
        pairing: PairingConfig,
        proxies: Vec<IpAddr>,
        fake_clock: bool,
    ) -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let clock = Arc::new(AtomicU64::new(1_800_000_000));
        if fake_clock {
            let read = clock.clone();
            store.set_clock(Arc::new(move || read.load(Ordering::SeqCst)));
        }
        let setup_code = store.ensure_setup_code().unwrap().unwrap();
        let server = Server::with_proxies(store, Vec::new(), Vec::new(), proxies, pairing);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        Self {
            root,
            base: format!("http://{addr}"),
            setup_code,
            server,
            task,
            clock,
        }
    }

    fn advance(&self, seconds: u64) {
        self.clock.fetch_add(seconds, Ordering::SeqCst);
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
    call_secret(agent, method, url, token, None, body)
}

fn call_secret(
    agent: &Agent,
    method: &str,
    url: &str,
    token: Option<&str>,
    joiner_secret: Option<&str>,
    body: Option<Value>,
) -> (u16, Vec<u8>) {
    let mut request = ureq::http::Request::builder().method(method).uri(url);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    if let Some(secret) = joiner_secret {
        request = request.header("X-Pairing-Secret", secret);
    }
    let body = body
        .map(|value| serde_json::to_vec(&value).unwrap())
        .unwrap_or_default();
    if !body.is_empty() {
        request = request.header("Content-Type", "application/json");
    }
    let request = request.body(body).unwrap();
    let mut response = agent.run(request).unwrap();
    let status = response.status().as_u16();
    let bytes = response.body_mut().read_to_vec().unwrap();
    (status, bytes)
}

fn json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap()
}

fn genesis_op() -> Value {
    let owner = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x21; 32]);
    let member_signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31; 32]);
    serde_json::to_value(owner.sign_create(
        &owner.public_hex(),
        pkm_sync::DeviceId::from_bytes([0xD1; 16]),
        &member_signer.public_hex(),
        &"aa".repeat(32),
    ))
    .unwrap()
}

fn setup(h: &Harness) -> (String, String, String) {
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/setup", h.base),
        None,
        Some(json!({"setup_code": h.setup_code, "device_name": "Member", "chain": genesis_op()})),
    );
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let value = json(&body);
    (
        value["vault_id"].as_str().unwrap().to_owned(),
        value["device_id"].as_str().unwrap().to_owned(),
        value["token"].as_str().unwrap().to_owned(),
    )
}

struct Mailbox {
    agent: Agent,
    base: String,
    slot: String,
    token: Option<String>,
    joiner_secret: Option<String>,
    after: Cell<u64>,
    last_sent: Vec<u8>,
    binding: [u8; 32],
}

impl Mailbox {
    fn new(base: &str, slot: &str, token: Option<String>) -> Self {
        let binding: [u8; 32] =
            Sha256::digest(format!("pkm-sync pairing slot {slot}").as_bytes()).into();
        Self {
            agent: agent(),
            base: base.to_owned(),
            slot: slot.to_owned(),
            token,
            joiner_secret: None,
            after: Cell::new(0),
            last_sent: Vec::new(),
            binding,
        }
    }

    fn auth(&self) -> Option<&str> {
        self.token.as_deref()
    }

    fn secret(&self) -> Option<&str> {
        self.joiner_secret.as_deref()
    }
}

impl pkm_pairing::Conn for Mailbox {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.last_sent = message.to_vec();
        let body = json!({"data": STANDARD.encode(message)});
        let (status, body) = call_secret(
            &self.agent,
            "POST",
            &format!("{}/v1/pairing/{}/messages", self.base, self.slot),
            self.auth(),
            self.secret(),
            Some(body),
        );
        if status != 200 {
            return Err(std::io::Error::other(format!(
                "pairing send: HTTP {status} {}",
                String::from_utf8_lossy(&body)
            )));
        }
        if let Some(secret) = json(&body)["joiner_secret"].as_str() {
            self.joiner_secret = Some(secret.to_owned());
        }
        Ok(())
    }

    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            if std::time::Instant::now() >= deadline {
                return Err(std::io::ErrorKind::TimedOut.into());
            }
            let (status, body) = call_secret(
                &self.agent,
                "GET",
                &format!(
                    "{}/v1/pairing/{}/messages?after={}",
                    self.base,
                    self.slot,
                    self.after.get()
                ),
                self.auth(),
                self.secret(),
                None,
            );
            if status != 200 {
                return Err(std::io::Error::other(format!(
                    "pairing recv: HTTP {status} {}",
                    String::from_utf8_lossy(&body)
                )));
            }
            let value = json(&body);
            if let Some(frame) = value["messages"]
                .as_array()
                .and_then(|frames| frames.first())
            {
                self.after.set(frame["seq"].as_u64().unwrap());
                return STANDARD
                    .decode(frame["data"].as_str().unwrap())
                    .map_err(|error| std::io::Error::other(error.to_string()));
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn binding(&self) -> [u8; 32] {
        self.binding
    }
}

/// Runs a complete pairing and returns the new device token and id.
fn pair(h: &Harness, vault: &str, member_token: &str) -> (String, String) {
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(member_token),
        Some(json!({})),
    );
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    let code = pkm_pairing::new_code();
    let public = "ab".repeat(32);
    let vault_id = vault.to_owned();
    let mut member = Mailbox::new(&h.base, &slot, Some(member_token.to_owned()));
    let mut newcomer = Mailbox::new(&h.base, &slot, None);
    let (member_result, newcomer_result) = thread::scope(|scope| {
        let member_code = code.clone();
        let member_base = h.base.clone();
        let member_slot = slot.clone();
        let member_public = public.clone();
        let member_token = member_token.to_owned();
        let member_vault = vault_id.clone();
        let member_thread = scope.spawn(move || {
            let accepted = accept_joiner(&mut member, &member_code, &mut || {})?;
            let pake = accepted.pake;
            let body = accepted.body;
            let (public, name) = std::str::from_utf8(&body)
                .ok()
                .and_then(|text| text.split_once('\n'))
                .ok_or(pkm_pairing::PakeError::Protocol)?;
            assert_eq!(name, "Browser");
            assert_eq!(public, member_public);
            let joiner_signer =
                pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x32; 32]);
            let joiner_device = pkm_sync::DeviceId::from_bytes([0xD2; 16]);
            let member_signer =
                pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31; 32]);
            let owner = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x21; 32]);
            let genesis = owner.sign_create(
                &owner.public_hex(),
                pkm_sync::DeviceId::from_bytes([0xD1; 16]),
                &member_signer.public_hex(),
                &"aa".repeat(32),
            );
            let genesis_id = genesis.id();
            let chain_add = member_signer.sign_add(
                vec![genesis_id],
                joiner_device,
                &joiner_signer.public_hex(),
                public,
            );
            let (status, body) = call(
                &agent(),
                "POST",
                &format!("{member_base}/v1/pairing/{member_slot}/approve"),
                Some(&member_token),
                Some(json!({"device_name": "Browser", "device_public": public, "chain_add": chain_add, "signing_public": joiner_signer.public_hex()})),
            );
            assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
            let value = json(&body);
            let token = value["token"].as_str().unwrap().to_owned();
            let device = value["device_id"].as_str().unwrap().to_owned();
            let secrets = PairingSecrets {
                vault_id: member_vault,
                server_content_key: [9u8; 32],
                device_token: token,
                root_signing_public: None,
                session: None,
            };
            let sealed = pake
                .seal_secrets(&secrets)
                .map_err(|_| PakeError::Protocol)?;
            member.send(&sealed)?;
            Ok::<_, pkm_pairing::PakeError>(device)
        });
        let newcomer_thread = scope.spawn(move || {
            let pake = establish(&mut newcomer, &code, true)?;
            newcomer.send(&pake.seal(JOINER, format!("{public}\nBrowser").as_bytes()))?;
            let sealed = newcomer.recv()?;
            let secrets = pake
                .open_secrets(&sealed)
                .map_err(|_| PakeError::Protocol)?;
            Ok::<_, pkm_pairing::PakeError>(secrets)
        });
        (
            member_thread.join().unwrap(),
            newcomer_thread.join().unwrap(),
        )
    });
    let device = member_result.unwrap();
    let secrets = newcomer_result.unwrap();
    assert_eq!(secrets.server_content_key, [9u8; 32]);
    assert_eq!(secrets.device_token.len(), 64);
    assert_eq!(secrets.vault_id, vault);
    (secrets.device_token, device)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_browser_pairs_through_the_server_and_receives_the_envelope() {
    let h = Harness::new(PairingConfig::default()).await;
    let (vault, _, token) = setup(&h);
    let (browser_token, _) = pair(&h, &vault, &token);
    let (status, body) = call(
        &agent(),
        "GET",
        &format!("{}/v1/vaults/{vault}/heads", h.base),
        Some(&browser_token),
        None,
    );
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let (status, body) = call(
        &agent(),
        "GET",
        &format!("{}/v1/vaults/{vault}/devices", h.base),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    let devices = json(&body)["devices"].as_array().unwrap().clone();
    assert_eq!(devices.len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_wrong_code_consumes_the_slot() {
    let h = Harness::new(PairingConfig::default()).await;
    let (vault, _, token) = setup(&h);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    let mut member = Mailbox::new(&h.base, &slot, Some(token.clone()));
    let mut newcomer = Mailbox::new(&h.base, &slot, None);
    let member_base = h.base.clone();
    let member_slot = slot.clone();
    let (member_result, newcomer_result) = thread::scope(|scope| {
        let member_thread = scope.spawn(move || {
            let mut cancel = || {
                let (status, _) = call(
                    &agent(),
                    "DELETE",
                    &format!("{member_base}/v1/pairing/{member_slot}"),
                    Some(&token),
                    None,
                );
                assert_eq!(status, 204);
            };
            accept_joiner(&mut member, "000000", &mut cancel)
        });
        let newcomer_thread = scope.spawn(move || {
            let pake = establish(&mut newcomer, "111111", true)?;
            newcomer.send(&pake.seal(JOINER, b"Browser"))?;
            Ok::<_, PakeError>(())
        });
        (
            member_thread.join().unwrap(),
            newcomer_thread.join().unwrap(),
        )
    });
    match member_result {
        Err(PakeError::WrongCode) => {}
        Ok(_) => panic!("the member accepted a different code"),
        Err(error) => panic!("the member failed with {error:?}"),
    }
    newcomer_result.unwrap();
    let (status, _) = call(
        &agent(),
        "GET",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        None,
        None,
    );
    assert_eq!(status, 404);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_unauthenticated_poster_is_refused_and_cannot_read() {
    let h = Harness::new(PairingConfig::default()).await;
    let (vault, _, token) = setup(&h);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();

    let first = json!({"data": STANDARD.encode(b"first")});
    let (status, body) = call_secret(
        &agent(),
        "POST",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        None,
        None,
        Some(first),
    );
    assert_eq!(status, 200);
    let joiner_secret = json(&body)["joiner_secret"].as_str().unwrap().to_owned();
    assert_eq!(joiner_secret.len(), 64);

    let other = json!({"data": STANDARD.encode(b"other")});
    let wrong_secret = "00".repeat(32);
    for secret in [None, Some(wrong_secret.as_str())] {
        let (status, _) = call_secret(
            &agent(),
            "POST",
            &format!("{}/v1/pairing/{slot}/messages", h.base),
            None,
            secret,
            Some(other.clone()),
        );
        assert_eq!(status, 404);
        let (status, _) = call_secret(
            &agent(),
            "GET",
            &format!("{}/v1/pairing/{slot}/messages", h.base),
            None,
            secret,
            None,
        );
        assert_eq!(status, 404);
    }

    let (status, _) = call(
        &agent(),
        "POST",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        Some(&token),
        Some(json!({"data": STANDARD.encode(b"member")})),
    );
    assert_eq!(status, 200);
    let (status, _) = call(
        &agent(),
        "GET",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        None,
        None,
    );
    assert_eq!(status, 404);
    let (status, body) = call_secret(
        &agent(),
        "GET",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        None,
        Some(&joiner_secret),
        None,
    );
    assert_eq!(status, 200);
    let frames = json(&body)["messages"].as_array().unwrap().clone();
    assert_eq!(frames.len(), 1);
    assert_eq!(
        frames[0]["data"].as_str().unwrap(),
        STANDARD.encode(b"member")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_replayed_joiner_pake_frame_ends_the_slot() {
    let h = Harness::new(PairingConfig::default()).await;
    let (vault, _, token) = setup(&h);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    let mut member = Mailbox::new(&h.base, &slot, Some(token.clone()));
    let mut newcomer = Mailbox::new(&h.base, &slot, None);
    let member_base = h.base.clone();
    let member_slot = slot.clone();
    let (member_result, newcomer_result) = thread::scope(|scope| {
        let member_thread = scope.spawn(move || {
            let mut cancel = || {
                let (status, _) = call(
                    &agent(),
                    "DELETE",
                    &format!("{member_base}/v1/pairing/{member_slot}"),
                    Some(&token),
                    None,
                );
                assert_eq!(status, 204);
            };
            accept_joiner(&mut member, "042917", &mut cancel)
        });
        let newcomer_thread = scope.spawn(move || {
            let _pake = establish(&mut newcomer, "042917", true)?;
            let replay = newcomer.last_sent.clone();
            newcomer.send(&replay)?;
            Ok::<_, PakeError>(())
        });
        (
            member_thread.join().unwrap(),
            newcomer_thread.join().unwrap(),
        )
    });
    match member_result {
        Err(PakeError::WrongCode) => {}
        Ok(_) => panic!("the member accepted a different code"),
        Err(error) => panic!("the member failed with {error:?}"),
    }
    newcomer_result.unwrap();
    let (status, _) = call(
        &agent(),
        "GET",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        None,
        None,
    );
    assert_eq!(status, 404);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pairing_expiry_uses_the_store_clock() {
    let h = Harness::with_clock(PairingConfig {
        ttl: Duration::from_secs(60),
        ..PairingConfig::default()
    })
    .await;
    let (vault, _, token) = setup(&h);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    let messages = format!("{}/v1/pairing/{slot}/messages", h.base);
    assert_eq!(
        call(&agent(), "GET", &messages, Some(&token), None).0,
        200,
        "a fresh slot is readable by its member"
    );
    h.advance(60);
    assert_eq!(
        call(&agent(), "GET", &messages, Some(&token), None).0,
        404,
        "a slot must expire when the store clock reaches expires_at"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slot_expires_and_can_be_cancelled() {
    let h = Harness::with_clock(PairingConfig {
        ttl: Duration::from_secs(1),
        ..PairingConfig::default()
    })
    .await;
    let (vault, _, token) = setup(&h);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    // Advance the store clock by exactly the TTL: no wall-clock sleep, no
    // dependence on where the request landed inside a wall-clock second.
    h.advance(1);
    let (status, _) = call(
        &agent(),
        "GET",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        None,
        None,
    );
    assert_eq!(status, 404);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    let (status, _) = call(
        &agent(),
        "DELETE",
        &format!("{}/v1/pairing/{slot}", h.base),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    let (status, _) = call(
        &agent(),
        "GET",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        None,
        None,
    );
    assert_eq!(status, 404);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approval_is_required_before_a_token_exists() {
    let h = Harness::new(PairingConfig::default()).await;
    let (vault, _, token) = setup(&h);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    let (status, _) = call(
        &agent(),
        "POST",
        &format!("{}/v1/pairing/{slot}/approve", h.base),
        None,
        Some(json!({"device_name": "Browser", "device_public": "ab".repeat(32)})),
    );
    assert_eq!(status, 404);
    let (status, body) = call(
        &agent(),
        "GET",
        &format!("{}/v1/vaults/{vault}/devices", h.base),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(json(&body)["devices"].as_array().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_revoked_token_gets_404_and_its_long_poll_closes() {
    let h = Harness::new(PairingConfig::default()).await;
    let (vault, _, token) = setup(&h);
    let (browser_token, browser_id) = pair(&h, &vault, &token);
    let base = h.base.clone();
    let poll_vault = vault.clone();
    let poll_token = browser_token.clone();
    let poll = thread::spawn(move || {
        call(
            &agent(),
            "GET",
            &format!("{base}/v1/vaults/{poll_vault}/changes?after=0&wait=25"),
            Some(&poll_token),
            None,
        )
    });
    let events_base = h.base.clone();
    let events_vault = vault.clone();
    let events_token = browser_token.clone();
    let events = thread::spawn(move || {
        call(
            &agent(),
            "GET",
            &format!("{events_base}/v1/vaults/{events_vault}/events"),
            Some(&events_token),
            None,
        )
    });
    thread::sleep(Duration::from_millis(200));
    let (status, _) = call(
        &agent(),
        "DELETE",
        &format!("{}/v1/vaults/{vault}/devices/{browser_id}", h.base),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    let (status, _) = poll.join().unwrap();
    assert_eq!(status, 404);
    let (status, body) = events.join().unwrap();
    assert_eq!(status, 200);
    assert!(String::from_utf8_lossy(&body).contains("seq"));
    let (status, _) = call(
        &agent(),
        "GET",
        &format!("{}/v1/vaults/{vault}/heads", h.base),
        Some(&browser_token),
        None,
    );
    assert_eq!(status, 404);
    let (status, body) = call(
        &agent(),
        "GET",
        &format!("{}/v1/vaults/{vault}/devices", h.base),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(json(&body)["devices"].as_array().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn setup_code_is_single_use_and_leaves_no_code_or_key() {
    let h = Harness::new(PairingConfig::default()).await;
    let code = h.setup_code.clone();
    let (vault, _, token) = setup(&h);
    let (status, _) = call(
        &agent(),
        "POST",
        &format!("{}/v1/setup", h.base),
        None,
        Some(json!({"setup_code": code, "device_name": "Again", "chain": genesis_op()})),
    );
    assert_eq!(status, 404);
    let (browser_token, _) = pair(&h, &vault, &token);
    let key = [9u8; 32];
    let key_hex: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
    assert!(!contains(h.root.path(), code.as_bytes()));
    assert!(!contains(h.root.path(), key_hex.as_bytes()));
    assert!(!h.root.path().join(SETUP_FILE).exists());
    let (status, _) = call(
        &agent(),
        "GET",
        &format!("{}/v1/vaults/{vault}/heads", h.base),
        Some(&browser_token),
        None,
    );
    assert_eq!(status, 200);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn slot_creation_and_setup_are_rate_limited() {
    let h = Harness::new(PairingConfig {
        slots_per_minute: 1,
        setup_per_minute: 1,
        ..PairingConfig::default()
    })
    .await;
    let (vault, _, token) = setup(&h);
    let (status, _) = call(
        &agent(),
        "POST",
        &format!("{}/v1/setup", h.base),
        None,
        Some(json!({"setup_code": h.setup_code, "device_name": "Again", "chain": genesis_op()})),
    );
    assert_eq!(status, 429);
    let first = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(first.0, 200);
    let second = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(second.0, 429);
}

fn contains(folder: &Path, needle: &[u8]) -> bool {
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            if contains(&path, needle) {
                return true;
            }
        } else if let Ok(bytes) = fs::read(&path)
            && bytes.windows(needle.len()).any(|window| window == needle)
        {
            return true;
        }
    }
    false
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_one_slot_is_active_per_vault() {
    let h = Harness::new(PairingConfig::default()).await;
    let (vault, _, token) = setup(&h);
    let first = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(first.0, 200);
    let second = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(second.0, 409);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pairing_messages_are_capped() {
    let h = Harness::new(PairingConfig {
        max_messages: 2,
        ..PairingConfig::default()
    })
    .await;
    let (vault, _, token) = setup(&h);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    let body = json!({"data": STANDARD.encode(b"one")});
    for _ in 0..2 {
        let (status, _) = call(
            &agent(),
            "POST",
            &format!("{}/v1/pairing/{slot}/messages", h.base),
            Some(&token),
            Some(body.clone()),
        );
        assert_eq!(status, 200);
    }
    let (status, _) = call(
        &agent(),
        "POST",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        Some(&token),
        Some(body),
    );
    assert_eq!(status, 429);
}

#[test]
fn setup_code_command_prints_the_code_to_stdout_only_once_per_store() {
    let root = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let binary = env!("CARGO_BIN_EXE_pkm-sync-server");
    let first = std::process::Command::new(binary)
        .arg(root.path())
        .arg("setup-code")
        .output()
        .unwrap();
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let code = String::from_utf8(first.stdout).unwrap();
    let code = code.trim();
    assert_eq!(code.len(), 64);
    assert!(!String::from_utf8_lossy(&first.stderr).contains(code));
    let second = std::process::Command::new(binary)
        .arg(root.path())
        .arg("setup-code")
        .output()
        .unwrap();
    assert!(second.status.success());
    assert_eq!(String::from_utf8(second.stdout).unwrap().trim(), code);
    assert!(contains(root.path(), code.as_bytes()));
}

/// A POST with extra headers, for the forwarding tests.
fn post_with_headers(url: &str, headers: &[(&str, &str)], body: Value) -> (u16, Vec<u8>) {
    let mut request = ureq::http::Request::builder()
        .method("POST")
        .uri(url)
        .header("Content-Type", "application/json");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let request = request.body(serde_json::to_vec(&body).unwrap()).unwrap();
    let mut response = agent().run(request).unwrap();
    let status = response.status().as_u16();
    (status, response.body_mut().read_to_vec().unwrap())
}

/// One setup attempt with a wrong code, as the client `forwarded` says.
/// A wrong code answers 404; a limited attempt answers 429.
fn attempt_setup(h: &Harness, forwarded: &str) -> u16 {
    post_with_headers(
        &format!("{}/v1/setup", h.base),
        &[("X-Forwarded-For", forwarded)],
        json!({"setup_code": "wrong", "device_name": "Member", "chain": genesis_op()}),
    )
    .0
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_spoofed_forwarded_for_is_ignored_without_a_trusted_proxy() {
    let h = Harness::new(PairingConfig {
        setup_per_minute: 1,
        ..PairingConfig::default()
    })
    .await;
    assert_eq!(attempt_setup(&h, "198.51.100.1"), 404);
    assert_eq!(attempt_setup(&h, "198.51.100.2"), 429);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_trusted_proxy_gives_each_forwarded_client_its_own_bucket() {
    let h = Harness::with_proxies(
        PairingConfig {
            setup_per_minute: 1,
            ..PairingConfig::default()
        },
        vec![IpAddr::from([127, 0, 0, 1])],
    )
    .await;
    assert_eq!(attempt_setup(&h, "198.51.100.1"), 404);
    // The proxy appends the real client last; a forged left entry changes nothing.
    assert_eq!(attempt_setup(&h, "192.0.2.9, 198.51.100.1"), 429);
    assert_eq!(attempt_setup(&h, "198.51.100.2"), 404);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_forwarded_for_from_an_untrusted_peer_is_ignored() {
    let h = Harness::with_proxies(
        PairingConfig {
            setup_per_minute: 1,
            ..PairingConfig::default()
        },
        vec![IpAddr::from([203, 0, 113, 7])],
    )
    .await;
    assert_eq!(attempt_setup(&h, "198.51.100.1"), 404);
    assert_eq!(attempt_setup(&h, "198.51.100.2"), 429);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn join_url_takes_its_scheme_from_forwarded_proto_only_from_a_trusted_proxy() {
    let cases = [
        (Vec::new(), "http"),
        (vec![IpAddr::from([203, 0, 113, 7])], "http"),
        (vec![IpAddr::from([127, 0, 0, 1])], "https"),
    ];
    for (proxies, scheme) in cases {
        let h = Harness::with_proxies(PairingConfig::default(), proxies).await;
        let (vault, _, token) = setup(&h);
        let bearer = format!("Bearer {token}");
        let (status, body) = post_with_headers(
            &format!("{}/v1/vaults/{vault}/pairing", h.base),
            &[
                ("Authorization", bearer.as_str()),
                ("X-Forwarded-Proto", "https"),
            ],
            json!({}),
        );
        assert_eq!(status, 200);
        let join_url = json(&body)["join_url"].as_str().unwrap().to_owned();
        assert!(
            join_url.starts_with(&format!("{scheme}://")),
            "expected {scheme}, got {join_url}"
        );
    }
}

/// Kills the server process when the test ends, even on failure.
#[cfg(unix)]
struct Running(std::process::Child);

#[cfg(unix)]
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A new state directory, private as the server requires.
fn private_state() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    root
}

#[test]
fn revoke_device_says_when_the_device_is_unknown_and_exits_nonzero() {
    let root = private_state();
    let binary = env!("CARGO_BIN_EXE_pkm-sync-server");
    let store = Store::open(root.path()).unwrap();
    let owner = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x21; 32]);
    let member_signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31; 32]);
    let genesis = owner.sign_create(
        &owner.public_hex(),
        pkm_sync::DeviceId::from_bytes([0xD1; 16]),
        &member_signer.public_hex(),
        &"aa".repeat(32),
    );
    let code = store.ensure_setup_code().unwrap().unwrap();
    store
        .setup_vault(&code, "Member", None, None, &genesis)
        .unwrap();
    let device = pkm_sync::DeviceId::random().unwrap().to_string();
    let output = Command::new(binary)
        .arg(root.path())
        .args(["revoke-device", &device])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains("no such device"));
    assert!(output.stdout.is_empty());
}

#[test]
fn setup_code_after_a_vault_exists_says_the_server_is_already_set_up() {
    let root = private_state();
    let binary = env!("CARGO_BIN_EXE_pkm-sync-server");
    let store = Store::open(root.path()).unwrap();
    let owner = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x21; 32]);
    let member_signer = pkm_sync_keys::signing::DeviceSigningKey::from_bytes([0x31; 32]);
    let genesis = owner.sign_create(
        &owner.public_hex(),
        pkm_sync::DeviceId::from_bytes([0xD1; 16]),
        &member_signer.public_hex(),
        &"aa".repeat(32),
    );
    let code = store.ensure_setup_code().unwrap().unwrap();
    store
        .setup_vault(&code, "Member", None, None, &genesis)
        .unwrap();
    let output = Command::new(binary)
        .arg(root.path())
        .arg("setup-code")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert!(
        String::from_utf8_lossy(&output.stderr)
            .contains("this server is already set up; add devices from the app")
    );
}

#[cfg(unix)]
#[test]
fn database_files_are_owner_only_even_under_a_permissive_umask() {
    use std::io::{BufRead, BufReader};
    use std::os::unix::fs::PermissionsExt;
    let root = private_state();
    let binary = env!("CARGO_BIN_EXE_pkm-sync-server");
    // The umask is set in the child shell only, so the test runner's own is untouched.
    let child = Command::new("sh")
        .arg("-c")
        .arg("umask 022; exec \"$0\" \"$@\"")
        .arg(binary)
        .arg(root.path())
        .args(["serve", "127.0.0.1:0"])
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut running = Running(child);
    let stderr = running.0.stderr.take().unwrap();
    let ready = BufReader::new(stderr)
        .lines()
        .map_while(Result::ok)
        .any(|line| line.contains("listening on"));
    assert!(ready, "the server did not start");
    for name in ["sync.sqlite3", "sync.sqlite3-wal", "sync.sqlite3-shm"] {
        let path = root.path().join(name);
        let mode = fs::metadata(&path)
            .unwrap_or_else(|error| panic!("{}: {error}", path.display()))
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600, "{name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pairing_message_size_is_capped_and_either_side_can_cancel() {
    let h = Harness::new(PairingConfig {
        max_body: 4,
        ..PairingConfig::default()
    })
    .await;
    let (vault, _, token) = setup(&h);
    let (status, body) = call(
        &agent(),
        "POST",
        &format!("{}/v1/vaults/{vault}/pairing", h.base),
        Some(&token),
        Some(json!({})),
    );
    assert_eq!(status, 200);
    let slot = json(&body)["slot"].as_str().unwrap().to_owned();
    let (status, _) = call(
        &agent(),
        "POST",
        &format!("{}/v1/pairing/{slot}/messages", h.base),
        None,
        Some(json!({"data": STANDARD.encode(b"12345")})),
    );
    assert_eq!(status, 429);
    let (status, _) = call(
        &agent(),
        "DELETE",
        &format!("{}/v1/pairing/{slot}", h.base),
        None,
        None,
    );
    assert_eq!(status, 204);
}
