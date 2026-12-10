//! `GET /v1/about` over real HTTP on a server that no device has claimed: the
//! source offer needs no auth, and it carries nothing but its four fields.

use std::{net::SocketAddr, sync::Arc, time::Duration};

use pkm_sync_server::{
    api::{Server, router},
    store::Store,
};
use serde_json::Value;
use tempfile::TempDir;
use ureq::Agent;

struct Harness {
    _root: TempDir,
    server: Arc<Server>,
    base: String,
    task: tokio::task::JoinHandle<()>,
}

impl Harness {
    async fn unclaimed() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        // A setup code exists and no vault does: the server is not yet claimed.
        assert!(store.ensure_setup_code().unwrap().is_some());
        let server = Server::new(store, Vec::new());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        Self {
            _root: root,
            server,
            base: format!("http://{addr}"),
            task,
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn about_endpoint_needs_no_auth_and_reveals_only_the_source_offer() {
    let h = Harness::unclaimed().await;
    // No Authorization header and no vault: the request is bare.
    let request = ureq::http::Request::builder()
        .method("GET")
        .uri(format!("{}/v1/about", h.base))
        .body(Vec::<u8>::new())
        .unwrap();
    let mut response = agent().run(request).unwrap();
    assert_eq!(response.status().as_u16(), 200);
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    assert!(
        content_type.starts_with("application/json"),
        "{content_type}"
    );
    let body: Value = serde_json::from_slice(&response.body_mut().read_to_vec().unwrap()).unwrap();

    assert_eq!(body["name"], "Frostflake sync server");
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(body["license"], "AGPL-3.0-or-later");
    assert_eq!(body["source"], "https://github.com/ondreu/frostflake");
    // Nothing else: no paths, hosts, devices or vaults.
    let keys: Vec<&str> = body
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys.len(), 4, "unexpected fields: {keys:?}");
}
