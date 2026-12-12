//! Native sync honors a server's delta-seconds `Retry-After` on a 429.
//! Synthetic in-process HTTP server; no real rate-limit wait.

use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpListener},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use pkm_sync::{VaultId, VaultKey};
use pkm_sync_native::{
    FileStateStore, SyncConfig, SyncService,
    service::{Phase, Timing},
};
use tempfile::tempdir;

struct Server {
    address: SocketAddr,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Server {
    fn start(retry_after: Option<&'static str>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = Arc::clone(&stop);
        let thread = thread::spawn(move || {
            while !stopped.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream
                            .set_read_timeout(Some(Duration::from_millis(200)))
                            .ok();
                        let mut request = [0_u8; 8192];
                        let _ = stream.read(&mut request);
                        let header = retry_after
                            .map_or(String::new(), |value| format!("Retry-After: {value}\r\n"));
                        let body = "{\"error\":\"epoch_rate_limited\"}";
                        let response = format!(
                            "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{header}Connection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(response.as_bytes());
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            address,
            stop,
            thread: Some(thread),
        }
    }

    fn url(&self) -> String {
        format!("http://{}", self.address)
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn start_service(server: &Server) -> (SyncService, tempfile::TempDir) {
    let vault_root = tempdir().unwrap();
    let state_root = tempdir().unwrap();
    let state = state_root.path().join("sync.state");
    let vault = pkm_vault_fs::Vault::open(vault_root.path()).unwrap();
    let store = FileStateStore::open_owned(&state).unwrap();
    let config = SyncConfig {
        server: server.url(),
        vault_id: VaultId::random().unwrap(),
        device: "Native retry test".into(),
        token: "synthetic-token".into(),
        key: VaultKey::generate().unwrap(),
        state,
        ca_pem: None,
        max_file_bytes: None,
        device_id: pkm_sync::DeviceId::from_bytes([0xD0; 16]),
    };
    let service = SyncService::start_with(
        vault,
        config,
        store,
        Timing {
            debounce: Duration::from_millis(10),
            interval: Duration::from_millis(20),
            min_backoff: Duration::from_millis(10),
            max_backoff: Duration::from_millis(100),
            poll_seconds: 1,
            ..Default::default()
        },
    );
    (service, state_root)
}

fn wait_for_retry(service: &SyncService) -> pkm_sync_native::SyncStatus {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let status = service.status();
        if status.state == Phase::Retrying {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "the service did not report a retry: {status:?}"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn a_retry_after_header_schedules_at_least_that_wait() {
    let server = Server::start(Some("120"));
    let (service, _root) = start_service(&server);
    let status = wait_for_retry(&service);
    service.stop();
    assert!(
        status.retry_in_seconds.unwrap_or(0) >= 119,
        "the service ignored Retry-After: {status:?}"
    );
}

#[test]
fn an_invalid_retry_after_header_falls_back_to_the_backoff() {
    let server = Server::start(Some("not-a-delta"));
    let (service, _root) = start_service(&server);
    let status = wait_for_retry(&service);
    service.stop();
    assert!(
        status.retry_in_seconds.unwrap_or(u64::MAX) <= 1,
        "an invalid header did not fall back to the short backoff: {status:?}"
    );
}
