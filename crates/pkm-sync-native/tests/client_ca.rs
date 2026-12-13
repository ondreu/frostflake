//! A private CA is an addition to the public roots, not a replacement.
//!
//! The server runs the normal sync router behind a fresh CA-signed TLS
//! certificate. The CLI must fail without the CA (the real
//! "could not be reached" path) and join with `--ca-file`.

use std::{process::Command, sync::Arc, thread, time::Duration};

use axum::Router;
use hyper_util::rt::TokioIo;
use pkm_mesh::RecoveryKit;
use pkm_sync_native::setup::{self, MemberStatus};
use pkm_sync_server::{
    api::{PairingConfig, Server, router},
    store::Store,
};
use rcgen::{
    BasicConstraints, CertificateParams, CertifiedIssuer, ExtendedKeyUsagePurpose, IsCa, KeyPair,
    KeyUsagePurpose, SanType,
};
use rustls::{
    ServerConfig,
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
};
use tempfile::TempDir;
use tokio_rustls::TlsAcceptor;
use tower::ServiceExt;

struct TlsHarness {
    _root: TempDir,
    base: String,
    code: String,
    server: Arc<Server>,
    task: tokio::task::JoinHandle<()>,
}

impl TlsHarness {
    async fn new() -> (Self, Vec<u8>) {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let code = store.ensure_setup_code().unwrap().unwrap();
        let server = Server::with_pairing_config(
            store,
            Vec::new(),
            Vec::new(),
            PairingConfig {
                ttl: Duration::from_secs(300),
                ..PairingConfig::default()
            },
        );

        let ca_key = KeyPair::generate().unwrap();
        let mut ca_params = CertificateParams::new(Vec::new()).unwrap();
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        ca_params.key_usages = vec![
            KeyUsagePurpose::KeyCertSign,
            KeyUsagePurpose::CrlSign,
            KeyUsagePurpose::DigitalSignature,
        ];
        let ca = CertifiedIssuer::self_signed(ca_params, ca_key).unwrap();

        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let server_key = KeyPair::generate().unwrap();
        let mut server_params = CertificateParams::new(vec!["localhost".into()]).unwrap();
        server_params
            .subject_alt_names
            .push(SanType::IpAddress("127.0.0.1".parse().unwrap()));
        server_params
            .extended_key_usages
            .push(ExtendedKeyUsagePurpose::ServerAuth);
        let server_cert = server_params.signed_by(&server_key, &ca).unwrap();
        let ca_pem = ca.pem().into_bytes();

        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let config = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from(server_cert.der().to_vec())],
                PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(server_key.serialize_der())),
            )
            .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(config));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone());
        let task = tokio::spawn(serve_tls(listener, acceptor, app));
        (
            Self {
                _root: root,
                base: format!("https://localhost:{}", addr.port()),
                code,
                server,
                task,
            },
            ca_pem,
        )
    }
}

async fn serve_tls(listener: tokio::net::TcpListener, acceptor: TlsAcceptor, app: Router) {
    loop {
        let (stream, peer) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(_) => return,
        };
        let acceptor = acceptor.clone();
        let app = app.clone();
        tokio::spawn(async move {
            let Ok(tls) = acceptor.accept(stream).await else {
                return;
            };
            let service = hyper::service::service_fn(
                move |request: hyper::Request<hyper::body::Incoming>| {
                    let app = app.clone();
                    async move {
                        let mut request = request.map(axum::body::Body::new);
                        request
                            .extensions_mut()
                            .insert(axum::extract::ConnectInfo(peer));
                        app.oneshot(request).await
                    }
                },
            );
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(TokioIo::new(tls), service)
                .await;
        });
    }
}

impl Drop for TlsHarness {
    fn drop(&mut self) {
        self.server.stop_waiting();
        self.task.abort();
    }
}

fn wait_for(host: &setup::PairingHost, wanted: impl Fn(&MemberStatus) -> bool) -> MemberStatus {
    for _ in 0..300 {
        let status = host.status();
        if wanted(&status) {
            return status;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("pairing status did not arrive: {:?}", host.status());
}

fn trust_for(
    harness: &TlsHarness,
    credentials: &setup::ServerCredentials,
    ca_pem: &[u8],
) -> pkm_sync_native::PinnedTrust {
    let transport = pkm_sync_native::http_transport(
        &harness.base,
        credentials.vault_id,
        &credentials.token,
        Some(ca_pem),
    )
    .unwrap();
    let chain = futures_executor::block_on(transport.chain()).unwrap();
    let base = credentials.trust.clone().unwrap_or_else(|| {
        pkm_sync_native::PinnedTrust::new_from_root(
            chain.owner_signing_public.clone().unwrap_or_default(),
        )
    });
    base.advance_chain(&chain.ops).unwrap()
}

fn cli_join(
    address: &str,
    code: &str,
    name: &str,
    ca: Option<&std::path::Path>,
) -> std::process::Output {
    let binary = env!("CARGO_BIN_EXE_pkm-sync-client");
    let mut command = Command::new(binary);
    command
        .arg("join")
        .arg(address)
        .arg(code)
        .arg(name)
        .env_remove("SSL_CERT_FILE");
    if let Some(ca) = ca {
        command.arg("--ca-file").arg(ca);
    }
    command.output().unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_private_ca_is_added_to_the_public_roots() {
    let (harness, ca_pem) = TlsHarness::new().await;
    let kit = RecoveryKit::generate();
    let first =
        setup::first_device_with_ca(&harness.base, &harness.code, "Desktop", &kit, Some(&ca_pem))
            .unwrap();

    let (host, offer) = setup::open_pairing(
        &harness.base,
        first.vault_id,
        &first.token,
        &first.key,
        setup::HostKeys {
            wrapping: None,
            signing: first.signing_key.clone(),
            trust: trust_for(&harness, &first, &ca_pem),
        },
        Some(&ca_pem),
    )
    .unwrap();
    let address = format!("{}/v1/pairing/{}", harness.base, offer.slot);
    let code = offer.code.clone();
    let without_ca = tokio::task::spawn_blocking(move || cli_join(&address, &code, "No CA", None))
        .await
        .unwrap();
    assert!(!without_ca.status.success());
    assert!(
        String::from_utf8_lossy(&without_ca.stderr).contains("could not be reached"),
        "{}",
        String::from_utf8_lossy(&without_ca.stderr)
    );
    host.cancel();

    let (host, offer) = setup::open_pairing(
        &harness.base,
        first.vault_id,
        &first.token,
        &first.key,
        setup::HostKeys {
            wrapping: None,
            signing: first.signing_key.clone(),
            trust: trust_for(&harness, &first, &ca_pem),
        },
        Some(&ca_pem),
    )
    .unwrap();
    let ca_file = harness._root.path().join("ca.pem");
    std::fs::write(&ca_file, &ca_pem).unwrap();
    let address = format!("{}/v1/pairing/{}", harness.base, offer.slot);
    let code = offer.code.clone();
    let ca_path = ca_file.clone();
    let joiner =
        tokio::task::spawn_blocking(move || cli_join(&address, &code, "With CA", Some(&ca_path)));
    let approved = wait_for(&host, |status| {
        matches!(status, MemberStatus::Approve { .. })
    });
    assert!(matches!(approved, MemberStatus::Approve { .. }));
    host.answer(true);
    let output = joiner.await.unwrap();
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("vault_id="));
    assert!(matches!(
        wait_for(&host, |status| matches!(status, MemberStatus::Added { .. })),
        MemberStatus::Added { .. }
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ssl_cert_file_is_used_when_ca_file_is_absent() {
    let (harness, ca_pem) = TlsHarness::new().await;
    let kit = RecoveryKit::generate();
    let first =
        setup::first_device_with_ca(&harness.base, &harness.code, "Desktop", &kit, Some(&ca_pem))
            .unwrap();
    let (host, offer) = setup::open_pairing(
        &harness.base,
        first.vault_id,
        &first.token,
        &first.key,
        setup::HostKeys {
            wrapping: None,
            signing: first.signing_key.clone(),
            trust: trust_for(&harness, &first, &ca_pem),
        },
        Some(&ca_pem),
    )
    .unwrap();
    let ca_file = harness._root.path().join("environment-ca.pem");
    std::fs::write(&ca_file, &ca_pem).unwrap();
    let address = format!("{}/v1/pairing/{}", harness.base, offer.slot);
    let code = offer.code.clone();
    let ca_path = ca_file.clone();
    let joiner = tokio::task::spawn_blocking(move || {
        Command::new(env!("CARGO_BIN_EXE_pkm-sync-client"))
            .arg("join")
            .arg(&address)
            .arg(&code)
            .arg("Env CA")
            .env("SSL_CERT_FILE", &ca_path)
            .output()
            .unwrap()
    });
    let approved = wait_for(&host, |status| {
        matches!(status, MemberStatus::Approve { .. })
    });
    assert!(matches!(approved, MemberStatus::Approve { .. }));
    host.answer(true);
    let output = joiner.await.unwrap();
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("vault_id="));
    assert!(matches!(
        wait_for(&host, |status| matches!(status, MemberStatus::Added { .. })),
        MemberStatus::Added { .. }
    ));
}

#[test]
fn the_error_never_echoes_the_ca_file() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("private-ca.pem");
    let secret =
        "-----BEGIN CERTIFICATE-----\\nsecret-certificate-body\\n-----END CERTIFICATE-----";
    std::fs::write(&path, secret).unwrap();
    let error = pkm_sync_native::ca_pem_from_file(&path).unwrap_err();
    assert!(error.contains("private-ca.pem"), "{error}");
    assert!(!error.contains("secret-certificate-body"), "{error}");
}
