//! Server setup against a real in-process pkm-sync-server: first device,
//! pairing, joining by link and address, removal, wrong codes, and expiry.

use std::{net::SocketAddr, sync::Arc, thread, time::Duration};

use pkm_mesh::RecoveryKit;
use pkm_sync::{DeviceId, VaultId};
use pkm_sync_native::{
    FileStateStore, SyncConfig, SyncService,
    setup::{self, MemberStatus, SetupError},
};
use pkm_sync_server::{
    api::{PairingConfig, Server, router},
    store::Store,
};
use tempfile::TempDir;

struct Harness {
    _root: TempDir,
    base: String,
    code: String,
    server: Arc<Server>,
    task: tokio::task::JoinHandle<()>,
}

impl Harness {
    async fn new(ttl: Duration) -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let code = store.ensure_setup_code().unwrap().unwrap();
        let server = Server::with_pairing_config(
            store,
            Vec::new(),
            Vec::new(),
            PairingConfig {
                ttl,
                ..PairingConfig::default()
            },
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        Self {
            _root: root,
            base: format!("http://{addr}"),
            code,
            server,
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

fn claim(h: &Harness, kit: &RecoveryKit) -> setup::ServerCredentials {
    setup::first_device(&h.base, &h.code, "Desktop", kit).unwrap()
}

fn add_device(
    h: &Harness,
    vault: VaultId,
    token: &str,
    key: &pkm_sync::envelope::VaultKey,
    name: &str,
    link: bool,
) -> setup::ServerCredentials {
    let (host, offer) = setup::open_pairing(&h.base, vault, token, key).unwrap();
    let address = if link {
        offer.join_url.clone()
    } else {
        h.base.clone()
    };
    let code = offer.code.clone();
    let name = name.to_owned();
    let joiner = thread::spawn(move || setup::join(&address, &code, &name));
    let approved = wait_for(&host, |status| {
        matches!(status, MemberStatus::Approve { .. })
    });
    assert!(matches!(approved, MemberStatus::Approve { .. }));
    host.answer(true);
    let joined = joiner.join().unwrap().unwrap();
    let added = wait_for(&host, |status| matches!(status, MemberStatus::Added { .. }));
    assert!(matches!(added, MemberStatus::Added { .. }));
    joined
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_typed_bare_address_reaches_the_server() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    // A user may type the address without a scheme, as the server prints it.
    let bare = h.base.strip_prefix("http://").unwrap();
    let first = setup::first_device(bare, &h.code, "Desktop", &kit).unwrap();
    assert_eq!(first.server, h.base);
    assert_eq!(first.key.as_bytes(), &kit.server_content_key(""));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_device_values_and_join_by_link_and_address() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    assert_eq!(first.vault_id.to_string().len(), 32);
    assert_eq!(first.token.len(), 64);
    assert_eq!(first.key.as_bytes(), &kit.server_content_key(""));

    let second = add_device(&h, first.vault_id, &first.token, &first.key, "Laptop", true);
    assert_eq!(second.vault_id, first.vault_id);
    assert_eq!(second.key.as_bytes(), first.key.as_bytes());

    let third = add_device(&h, first.vault_id, &first.token, &first.key, "Phone", false);
    assert_eq!(third.vault_id, first.vault_id);

    let devices = setup::devices(&h.base, first.vault_id, &first.token).unwrap();
    assert_eq!(devices.len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_wrong_code_fails_and_consumes_the_slot() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let (host, offer) =
        setup::open_pairing(&h.base, first.vault_id, &first.token, &first.key).unwrap();
    let wrong = if offer.code == "000000" {
        "111111"
    } else {
        "000000"
    };
    let joiner = thread::spawn(move || setup::join(&offer.join_url, wrong, "Laptop"));
    let status = wait_for(&host, |status| {
        matches!(status, MemberStatus::Failed { .. })
    });
    assert!(matches!(
        status,
        MemberStatus::Failed {
            code: "wrong_code",
            ..
        }
    ));
    assert!(matches!(joiner.join().unwrap(), Err(SetupError::WrongCode)));
    host.cancel();
    let again = setup::open_pairing(&h.base, first.vault_id, &first.token, &first.key);
    assert!(again.is_ok(), "second open: {:?}", again.err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_expired_slot_refuses_a_joiner() {
    let h = Harness::new(Duration::from_secs(1)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let (host, offer) =
        setup::open_pairing(&h.base, first.vault_id, &first.token, &first.key).unwrap();
    tokio::time::sleep(Duration::from_millis(1_200)).await;
    assert!(matches!(
        setup::join(&offer.join_url, &offer.code, "Laptop"),
        Err(SetupError::PairingExpired)
    ));
    let status = wait_for(&host, |status| {
        matches!(status, MemberStatus::Failed { .. })
    });
    assert!(matches!(status, MemberStatus::Failed { .. }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_revoked_device_sync_stops_with_the_plain_error() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let second = add_device(&h, first.vault_id, &first.token, &first.key, "Laptop", true);
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("Note.md"), "synthetic\n").unwrap();
    let vault = pkm_vault_fs::Vault::open(root.path()).unwrap();
    let mut replica = vault.view().unwrap();
    replica.set_scopes(None, None).unwrap();
    let state = root.path().join("state");
    let store = FileStateStore::open_owned(&state).unwrap();
    let config = SyncConfig {
        server: h.base.clone(),
        vault_id: first.vault_id,
        device: "Laptop".into(),
        token: second.token.clone(),
        key: second.key.clone(),
        state,
        ca_pem: None,
        max_file_bytes: None,
    };
    let service = SyncService::start_with(
        replica,
        config,
        store,
        pkm_sync_native::service::Timing {
            debounce: Duration::from_millis(20),
            interval: Duration::from_millis(100),
            min_backoff: Duration::from_millis(20),
            max_backoff: Duration::from_millis(100),
            poll_seconds: 1,
        },
    );
    let device: DeviceId = setup::devices(&h.base, first.vault_id, &first.token)
        .unwrap()
        .into_iter()
        .find(|device| device.name == "Laptop")
        .unwrap()
        .device;
    setup::revoke(&h.base, first.vault_id, &first.token, device).unwrap();
    let mut last = None;
    for _ in 0..100 {
        let status = service.status();
        last = status.last_error.clone();
        if last
            .as_deref()
            .is_some_and(|error| error.contains("removed"))
        {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    service.stop();
    assert!(
        last.as_deref()
            .is_some_and(|error| error.contains("removed from the vault")),
        "last error: {last:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_revoked_device_is_gone_from_the_list_and_its_token_fails() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let second = add_device(&h, first.vault_id, &first.token, &first.key, "Laptop", true);
    let device: DeviceId = setup::devices(&h.base, first.vault_id, &first.token)
        .unwrap()
        .into_iter()
        .find(|device| device.name == "Laptop")
        .unwrap()
        .device;
    setup::revoke(&h.base, first.vault_id, &first.token, device).unwrap();
    let devices = setup::devices(&h.base, first.vault_id, &first.token).unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(
        setup::devices(&h.base, first.vault_id, &second.token),
        Err(SetupError::Revoked)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_joiner_fetches_the_epoch_wrapped_for_it() {
    use pkm_sync::{
        Content, EpochPublish, FileId, KeyEpoch, KeyRing, VaultKey, Version, VersionId, WrappedKey,
        protocol::{open_content, seal_content},
    };
    use pkm_sync_native::wrapping::keyring_from_epochs;

    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let second = add_device(&h, first.vault_id, &first.token, &first.key, "Phone", true);
    let store = h.server.store();
    store
        .set_wrapping_public(
            first.vault_id,
            first.device_id.unwrap(),
            &first.wrapping_key.public_hex(),
        )
        .unwrap();
    let devices = store.devices(first.vault_id).unwrap();
    let phone = devices
        .iter()
        .find(|device| device.name == "Phone")
        .unwrap()
        .device;
    assert_eq!(
        store.wrapping_public(first.vault_id, phone).unwrap(),
        Some(second.wrapping_key.public_hex())
    );

    let epoch = KeyEpoch::random().unwrap();
    let epoch_key = VaultKey::generate().unwrap();
    let first_public = first.wrapping_key.public_hex();
    let second_public = second.wrapping_key.public_hex();
    let wraps = devices
        .iter()
        .map(|device| WrappedKey {
            device: device.device,
            sealed: first
                .wrapping_key
                .wrap_for(
                    if device.device == first.device_id.unwrap() {
                        &first_public
                    } else {
                        &second_public
                    },
                    epoch,
                    epoch_key.as_bytes(),
                )
                .unwrap(),
        })
        .collect();
    // The vault was claimed with a recovery kit, so every epoch also carries
    // a wrap sealed to the kit's recovery public key.
    let recovery_public = store
        .epochs_for(first.vault_id, first.device_id.unwrap())
        .unwrap()
        .recovery_public
        .expect("a vault claimed with a kit has a recovery public key");
    let recovery = Some(
        first
            .wrapping_key
            .wrap_for(&recovery_public, epoch, epoch_key.as_bytes())
            .unwrap(),
    );
    store
        .publish_epoch(
            first.vault_id,
            first.device_id.unwrap(),
            &EpochPublish {
                epoch,
                parent: None,
                wraps,
                recovery,
            },
        )
        .unwrap();

    let transport =
        pkm_sync_native::http_transport(&h.base, first.vault_id, &second.token, None).unwrap();
    let epochs = futures_executor::block_on(transport.epochs()).unwrap();
    let ring: KeyRing =
        keyring_from_epochs(&second.wrapping_key, second.key.clone(), &epochs).unwrap();
    assert_eq!(ring.current_epoch(), epoch);
    assert_eq!(ring.key(epoch).unwrap().as_bytes(), epoch_key.as_bytes());

    let file = FileId::random().unwrap();
    let version = VersionId::random().unwrap();
    let blobs = seal_content(
        &ring,
        first.vault_id,
        file,
        version,
        epoch,
        b"after joining",
    )
    .unwrap();
    let version_record = Version {
        version_id: version,
        file_id: file,
        key_epoch: epoch,
        parent: None,
        group: None,
        content: Content::Chunks {
            blobs: blobs.iter().map(|(id, _)| *id).collect(),
        },
        metadata: String::new(),
    };
    assert_eq!(
        open_content(
            &ring,
            first.vault_id,
            &version_record,
            &blobs
                .iter()
                .map(|(_, blob)| blob.clone())
                .collect::<Vec<_>>(),
        )
        .unwrap(),
        b"after joining"
    );

    let bad_epoch = KeyEpoch::random().unwrap();
    let bad_wraps = devices
        .iter()
        .map(|device| WrappedKey {
            device: device.device,
            sealed: "AAAA".into(),
        })
        .collect();
    store
        .publish_epoch(
            first.vault_id,
            first.device_id.unwrap(),
            &EpochPublish {
                epoch: bad_epoch,
                parent: Some(epoch),
                wraps: bad_wraps,
                recovery: Some("AAAA".into()),
            },
        )
        .unwrap();
    let epochs = futures_executor::block_on(transport.epochs()).unwrap();
    assert!(keyring_from_epochs(&second.wrapping_key, second.key.clone(), &epochs).is_err());
}
