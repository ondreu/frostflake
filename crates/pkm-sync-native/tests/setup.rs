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

/// Advances a credentials pin with the served chain (docs 4.9).
fn trust_for(h: &Harness, credentials: &setup::ServerCredentials) -> pkm_sync_native::PinnedTrust {
    let transport =
        pkm_sync_native::http_transport(&h.base, credentials.vault_id, &credentials.token, None)
            .unwrap();
    let chain = futures_executor::block_on(transport.chain()).unwrap();
    let base = credentials.trust.clone().unwrap_or_else(|| {
        pkm_sync_native::PinnedTrust::new_from_root(
            chain.owner_signing_public.clone().unwrap_or_default(),
        )
    });
    base.advance_chain(&chain.ops).unwrap()
}

/// Builds a signed publish for `epoch` wrapping `key` to each device.
fn signed_publish(
    vault_id: VaultId,
    publisher: &pkm_sync_native::DeviceSigningKey,
    epoch: pkm_sync::KeyEpoch,
    parent: Option<pkm_sync::KeyEpoch>,
    wraps: Vec<pkm_sync::WrappedKey>,
    recovery: Option<String>,
) -> pkm_sync::EpochPublish {
    let digest = pkm_sync::chain::wraps_digest_of(&wraps, recovery.as_deref());
    let publisher_hex = publisher.public_hex();
    pkm_sync::EpochPublish {
        epoch,
        parent,
        wraps,
        recovery,
        vault: vault_id,
        wraps_digest: digest.clone(),
        signature: publisher.sign_epoch_publication(
            vault_id,
            epoch,
            parent,
            &digest,
            &publisher_hex,
        ),
        publisher: publisher_hex,
    }
}

fn add_device_as(
    h: &Harness,
    vault: VaultId,
    token: &str,
    key: &pkm_sync::envelope::VaultKey,
    name: &str,
    link: bool,
    member: &setup::ServerCredentials,
) -> setup::ServerCredentials {
    let trust = trust_for(h, member);
    let (host, offer) = setup::open_pairing(
        &h.base,
        vault,
        token,
        key,
        setup::HostKeys {
            wrapping: None,
            signing: member.signing_key.clone(),
            trust,
        },
        None,
    )
    .unwrap();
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

    let second = add_device_as(
        &h,
        first.vault_id,
        &first.token,
        &first.key,
        "Laptop",
        true,
        &first,
    );
    assert_eq!(second.vault_id, first.vault_id);
    assert_eq!(second.key.as_bytes(), first.key.as_bytes());

    let third = add_device_as(
        &h,
        first.vault_id,
        &first.token,
        &first.key,
        "Phone",
        false,
        &first,
    );
    assert_eq!(third.vault_id, first.vault_id);

    let devices = setup::devices(&h.base, first.vault_id, &first.token).unwrap();
    assert_eq!(devices.len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_wrong_code_fails_and_consumes_the_slot() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let (host, offer) = setup::open_pairing(
        &h.base,
        first.vault_id,
        &first.token,
        &first.key,
        setup::HostKeys {
            wrapping: None,
            signing: first.signing_key.clone(),
            trust: trust_for(&h, &first),
        },
        None,
    )
    .unwrap();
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
    let again = setup::open_pairing(
        &h.base,
        first.vault_id,
        &first.token,
        &first.key,
        setup::HostKeys {
            wrapping: None,
            signing: first.signing_key.clone(),
            trust: trust_for(&h, &first),
        },
        None,
    );
    assert!(again.is_ok(), "second open: {:?}", again.err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_expired_slot_refuses_a_joiner() {
    let h = Harness::new(Duration::from_secs(1)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let (host, offer) = setup::open_pairing(
        &h.base,
        first.vault_id,
        &first.token,
        &first.key,
        setup::HostKeys {
            wrapping: None,
            signing: first.signing_key.clone(),
            trust: trust_for(&h, &first),
        },
        None,
    )
    .unwrap();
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
    let second = add_device_as(
        &h,
        first.vault_id,
        &first.token,
        &first.key,
        "Laptop",
        true,
        &first,
    );
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("Note.md"), "synthetic\n").unwrap();
    let vault = pkm_vault_fs::Vault::open(root.path()).unwrap();
    let mut replica = vault.view().unwrap();
    replica.set_scopes(None, None).unwrap();
    let state = root.path().join("state");
    let store = FileStateStore::open_owned(&state).unwrap();
    store.save_wrapping_key(&second.wrapping_key).unwrap();
    store.save_signing_key(&second.signing_key).unwrap();
    if let Some(trust) = &second.trust {
        store.save_trust(trust).unwrap();
    }
    let config = SyncConfig {
        server: h.base.clone(),
        vault_id: first.vault_id,
        device: "Laptop".into(),
        token: second.token.clone(),
        key: second.key.clone(),
        state,
        ca_pem: None,
        max_file_bytes: None,
        device_id: second.device_id.unwrap(),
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
            ..Default::default()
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
    let second = add_device_as(
        &h,
        first.vault_id,
        &first.token,
        &first.key,
        "Laptop",
        true,
        &first,
    );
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
        Content, FileId, KeyEpoch, KeyRing, VaultKey, Version, VersionId, WrappedKey,
        protocol::{open_content, seal_content},
    };
    use pkm_sync_native::wrapping::keyring_from_epochs;

    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let second = add_device_as(
        &h,
        first.vault_id,
        &first.token,
        &first.key,
        "Phone",
        true,
        &first,
    );
    let store = h.server.store();
    let registration = first.signing_key.sign_wrapping_registration(
        first.vault_id,
        first.device_id.unwrap(),
        &first.wrapping_key.public_hex(),
    );
    store
        .set_wrapping_public(
            first.vault_id,
            first.device_id.unwrap(),
            &first.wrapping_key.public_hex(),
            &registration,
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
            &signed_publish(
                first.vault_id,
                &first.signing_key,
                epoch,
                None,
                wraps,
                recovery,
            ),
        )
        .unwrap();

    let transport =
        pkm_sync_native::http_transport(&h.base, first.vault_id, &second.token, None).unwrap();
    let epochs = futures_executor::block_on(transport.epochs()).unwrap();
    let trust = trust_for(&h, &second);
    let ring: KeyRing = keyring_from_epochs(
        &second.wrapping_key,
        second.key.clone(),
        &epochs,
        &trust,
        first.vault_id,
        second.device_id.unwrap(),
    )
    .unwrap();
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
            &signed_publish(
                first.vault_id,
                &first.signing_key,
                bad_epoch,
                Some(epoch),
                bad_wraps,
                Some("AAAA".into()),
            ),
        )
        .unwrap();
    let epochs = futures_executor::block_on(transport.epochs()).unwrap();
    assert!(
        keyring_from_epochs(
            &second.wrapping_key,
            second.key.clone(),
            &epochs,
            &trust,
            first.vault_id,
            second.device_id.unwrap(),
        )
        .is_err()
    );
}

/// Rotates the vault key once from `credentials`, which registers its
/// wrapping key first; returns the new epoch.
fn rotate_once(
    h: &Harness,
    credentials: &setup::ServerCredentials,
    state: &FileStateStore,
) -> pkm_sync::KeyEpoch {
    let transport =
        pkm_sync_native::http_transport(&h.base, credentials.vault_id, &credentials.token, None)
            .unwrap();
    let signature = credentials.signing_key.sign_wrapping_registration(
        credentials.vault_id,
        credentials.device_id.unwrap(),
        &credentials.wrapping_key.public_hex(),
    );
    futures_executor::block_on(
        transport.register_wrapping(&credentials.wrapping_key.public_hex(), &signature),
    )
    .unwrap();
    let trust = trust_for(h, credentials);
    let report = futures_executor::block_on(pkm_sync_native::rotation::rotate_fresh(
        &transport,
        credentials.vault_id,
        credentials.device_id.unwrap(),
        &credentials.wrapping_key,
        &credentials.signing_key,
        &trust,
        credentials.key.clone(),
        state,
        None,
    ))
    .unwrap();
    assert!(report.done);
    report.epoch
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_web_session_approved_after_a_rotation_gets_a_lease_and_every_epoch_key() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    let state_dir = tempfile::tempdir().unwrap();
    let state = FileStateStore::open(state_dir.path()).unwrap();
    state.save_wrapping_key(&first.wrapping_key).unwrap();
    let epoch = tokio::task::block_in_place(|| rotate_once(&h, &first, &state));

    // Without a wrapping key the member cannot hand the new epoch on, so the
    // approval stops instead of creating a device that cannot read.
    let (host, offer) = setup::open_pairing(
        &h.base,
        first.vault_id,
        &first.token,
        &first.key,
        setup::HostKeys {
            wrapping: None,
            signing: first.signing_key.clone(),
            trust: trust_for(&h, &first),
        },
        None,
    )
    .unwrap();
    let code = offer.code.clone();
    let address = offer.join_url.clone();
    let joiner = thread::spawn(move || setup::join_session(&address, &code, "Browser"));
    let request = wait_for(&host, |status| {
        matches!(status, MemberStatus::Approve { .. })
    });
    assert!(
        matches!(request, MemberStatus::Approve { session: true, .. }),
        "{request:?}"
    );
    host.answer(true);
    let failed = wait_for(&host, |status| {
        matches!(status, MemberStatus::Failed { .. })
    });
    assert!(
        matches!(
            failed,
            MemberStatus::Failed {
                code: "missing_epoch_key",
                ..
            }
        ),
        "{failed:?}"
    );
    assert!(joiner.join().unwrap().is_err());
    host.cancel();

    let (host, offer) = setup::open_pairing(
        &h.base,
        first.vault_id,
        &first.token,
        &first.key,
        setup::HostKeys {
            wrapping: Some(first.wrapping_key.clone()),
            signing: first.signing_key.clone(),
            trust: trust_for(&h, &first),
        },
        None,
    )
    .unwrap();
    let code = offer.code.clone();
    let address = offer.join_url.clone();
    let joiner = thread::spawn(move || setup::join_session(&address, &code, "Browser"));
    wait_for(&host, |status| {
        matches!(status, MemberStatus::Approve { session: true, .. })
    });
    host.answer_with(
        true,
        setup::SessionApproval {
            lease_seconds: Some(600),
            read_only: true,
            bootstrap: Some(r#"{"profile":{"preset":"journal"}}"#.into()),
        },
    );
    let session = joiner.join().unwrap().unwrap();
    wait_for(&host, |status| matches!(status, MemberStatus::Added { .. }));
    let grant = session.session.clone().expect("a session grant");
    assert!(grant.read_only);
    assert_eq!(
        grant.bootstrap.as_deref(),
        Some(r#"{"profile":{"preset":"journal"}}"#)
    );
    assert_eq!(
        Some(grant.device_id.clone()),
        session.device_id.map(|id| id.to_string())
    );
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    assert!(grant.expires_at > now + 590 && grant.expires_at <= now + 601);

    // The session can open the rotated epoch with its own wrapping key, and
    // it gets the same key the member holds.
    let transport =
        pkm_sync_native::http_transport(&h.base, session.vault_id, &session.token, None).unwrap();
    let epochs =
        tokio::task::block_in_place(|| futures_executor::block_on(transport.epochs())).unwrap();
    let session_trust = trust_for(&h, &session);
    let ring = pkm_sync_native::wrapping::keyring_from_epochs(
        &session.wrapping_key,
        session.key.clone(),
        &epochs,
        &session_trust,
        session.vault_id,
        session.device_id.unwrap(),
    )
    .unwrap();
    assert_eq!(ring.current_epoch(), epoch);
    let member_transport =
        pkm_sync_native::http_transport(&h.base, first.vault_id, &first.token, None).unwrap();
    let member_epochs =
        tokio::task::block_in_place(|| futures_executor::block_on(member_transport.epochs()))
            .unwrap();
    let member_trust = trust_for(&h, &first);
    let member_ring = pkm_sync_native::wrapping::keyring_from_epochs(
        &first.wrapping_key,
        first.key.clone(),
        &member_epochs,
        &member_trust,
        first.vault_id,
        first.device_id.unwrap(),
    )
    .unwrap();
    assert_eq!(ring.current().as_bytes(), member_ring.current().as_bytes());
}

/// A host that ends as soon as it has approved (the `add-session` command
/// exits then) must leave the sealed envelope for the joiner: cancelling an
/// approved pairing used to delete the slot before the joiner read it.
#[tokio::test(flavor = "multi_thread")]
async fn a_host_dropped_right_after_approval_still_lets_the_joiner_finish() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = claim(&h, &kit);
    for round in 0..3 {
        let (host, offer) = setup::open_pairing(
            &h.base,
            first.vault_id,
            &first.token,
            &first.key,
            setup::HostKeys {
                wrapping: Some(first.wrapping_key.clone()),
                signing: first.signing_key.clone(),
                trust: trust_for(&h, &first),
            },
            None,
        )
        .unwrap();
        let code = offer.code.clone();
        let address = offer.join_url.clone();
        let joiner = thread::spawn(move || setup::join_session(&address, &code, "Browser"));
        wait_for(&host, |status| {
            matches!(status, MemberStatus::Approve { session: true, .. })
        });
        host.answer_with(true, setup::SessionApproval::default());
        wait_for(&host, |status| matches!(status, MemberStatus::Added { .. }));
        drop(host);
        let joined = tokio::task::block_in_place(|| joiner.join().unwrap());
        assert!(joined.is_ok(), "round {round}: {:?}", joined.err());
    }
}

/// Claims a vault with a passphrase-protected kit, the way the desktop
/// host does (owner-signed genesis over the passphrase-derived keys).
fn claim_with_passphrase(
    h: &Harness,
    kit: &RecoveryKit,
    passphrase: &str,
) -> setup::ServerCredentials {
    let owner = pkm_sync_native::DeviceSigningKey::from_bytes(kit.owner_signing_secret(passphrase));
    let signing = pkm_sync_native::DeviceSigningKey::generate().unwrap();
    let wrapping = pkm_sync_native::WrappingKey::generate().unwrap();
    let device_id = DeviceId::from_bytes([0xA1; 16]);
    let genesis = owner.sign_create(
        &owner.public_hex(),
        device_id,
        &signing.public_hex(),
        &wrapping.public_hex(),
    );
    let mut credentials = setup::first_device_genesis(
        setup::ClaimParams {
            server: h.base.clone(),
            setup_code: h.code.clone(),
            device_name: "Desktop".to_owned(),
            key: kit.server_content_key(passphrase),
            recovery_public: Some(kit.recovery_public(passphrase)),
            passphrase: None,
        },
        genesis,
        setup::ClaimKeys {
            wrapping,
            signing,
            device_id,
        },
        None,
    )
    .unwrap();
    credentials.device_id = Some(device_id);
    credentials
}

fn recover_with(
    h: &Harness,
    kit: &RecoveryKit,
    passphrase: &str,
) -> Result<setup::ServerCredentials, setup::SetupError> {
    setup::recover_device(
        &h.base,
        "Restored",
        kit.server_content_key(passphrase),
        &kit.recovery_public(passphrase),
        kit.owner_signing_secret(passphrase),
    )
}

fn start_service(
    h: &Harness,
    credentials: &setup::ServerCredentials,
    dir: &std::path::Path,
    device_name: &str,
    epoch_keys: Option<&std::collections::BTreeMap<pkm_sync::KeyEpoch, pkm_sync::VaultKey>>,
) -> SyncService {
    let vault = pkm_vault_fs::Vault::open(dir).unwrap();
    let mut replica = vault.view().unwrap();
    replica.set_scopes(None, None).unwrap();
    let state = dir.join("state");
    let store = FileStateStore::open_owned(&state).unwrap();
    store.save_wrapping_key(&credentials.wrapping_key).unwrap();
    store.save_signing_key(&credentials.signing_key).unwrap();
    if let Some(trust) = &credentials.trust {
        store.save_trust(trust).unwrap();
    }
    if let Some(keys) = epoch_keys {
        store.save_epoch_keys(keys).unwrap();
    }
    let config = SyncConfig {
        server: h.base.clone(),
        vault_id: credentials.vault_id,
        device: device_name.to_owned(),
        token: credentials.token.clone(),
        key: credentials.key.clone(),
        state,
        ca_pem: None,
        max_file_bytes: None,
        device_id: credentials.device_id.unwrap(),
    };
    SyncService::start_with(
        replica,
        config,
        store,
        pkm_sync_native::service::Timing {
            debounce: Duration::from_millis(20),
            interval: Duration::from_millis(100),
            min_backoff: Duration::from_millis(20),
            max_backoff: Duration::from_millis(100),
            poll_seconds: 1,
            ..Default::default()
        },
    )
}

/// A passphrase kit restored on the same server re-admits a fresh device
/// to the SAME vault, and a note synced by the first device arrives byte
/// for byte. A wrong passphrase (and a different kit) is refused and
/// admits nothing. This pins the restore contract the Android harness
/// checks end to end; before the recover flow existed, restore claimed a
/// brand-new vault and synced notes never arrived.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_passphrase_kit_restores_the_same_vault_and_its_notes() {
    const PASS: &str = "the synthetic restore passphrase";
    const WRONG: &str = "a synthetic wrong passphrase";
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate_with_passphrase(PASS);
    let first = claim_with_passphrase(&h, &kit, PASS);

    let dir_a = tempfile::tempdir().unwrap();
    let note = b"\xef\xbb\xbf# Kit note\r\n\r\nsynced bytes\r\n";
    std::fs::write(dir_a.path().join("Note.md"), note).unwrap();
    let service_a = start_service(&h, &first, dir_a.path(), "Desktop", None);
    for _ in 0..200 {
        if !h
            .server
            .store()
            .heads(first.vault_id)
            .unwrap()
            .heads
            .is_empty()
        {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    assert!(
        !h.server
            .store()
            .heads(first.vault_id)
            .unwrap()
            .heads
            .is_empty(),
        "the note never reached the server"
    );

    // Wrong passphrase and a foreign kit are both refused, same answer.
    let renamed = RecoveryKit::from_words_with_passphrase(&kit.words().join(" "), WRONG).unwrap();
    assert!(
        recover_with(&h, &renamed, WRONG).is_err(),
        "a wrong passphrase was admitted"
    );
    let foreign = RecoveryKit::generate_with_passphrase(PASS);
    assert!(
        recover_with(&h, &foreign, PASS).is_err(),
        "a foreign kit was admitted"
    );
    let devices = setup::devices(&h.base, first.vault_id, &first.token).unwrap();
    assert_eq!(devices.len(), 1, "a refused restore admitted a device");

    // Right passphrase: same vault, new device, notes arrive intact.
    let restored_kit =
        RecoveryKit::from_words_with_passphrase(&kit.words().join(" "), PASS).unwrap();
    let restored = recover_with(&h, &restored_kit, PASS).unwrap();
    assert_eq!(restored.vault_id, first.vault_id);
    assert_eq!(restored.key.as_bytes(), first.key.as_bytes());
    let devices = setup::devices(&h.base, first.vault_id, &first.token).unwrap();
    let names: Vec<&str> = devices.iter().map(|d| d.name.as_str()).collect();
    assert!(names.contains(&"Restored"), "devices: {names:?}");

    let dir_b = tempfile::tempdir().unwrap();
    let service_b = start_service(&h, &restored, dir_b.path(), "Restored", None);
    let mut arrived = None;
    for _ in 0..200 {
        if let Ok(bytes) = std::fs::read(dir_b.path().join("Note.md")) {
            arrived = Some(bytes);
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    service_b.stop();
    service_a.stop();
    assert_eq!(arrived.as_deref(), Some(note.as_slice()));
}

/// After a rotation, epochs published before a kit restore have no
/// device wrap for the fresh device. The restore unwraps them from
/// their recovery wraps and keeps the keys in the sync state; the
/// service merges them into its ring, so a note synced at the rotated
/// epoch still arrives byte for byte. Without the persisted keys the
/// recovered service cannot open the note at all.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rotated_vault_restores_its_notes_from_the_kit() {
    const PASS: &str = "the synthetic rotated restore passphrase";
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate_with_passphrase(PASS);
    let first = claim_with_passphrase(&h, &kit, PASS);

    // Rotate once (as a device removal would), then sync at the new epoch.
    let state_dir = tempfile::tempdir().unwrap();
    let state = FileStateStore::open(state_dir.path()).unwrap();
    state.save_wrapping_key(&first.wrapping_key).unwrap();
    let epoch = tokio::task::block_in_place(|| rotate_once(&h, &first, &state));
    assert!(!epoch.is_initial());

    let dir_a = tempfile::tempdir().unwrap();
    let note = b"rotated-epoch bytes\r\n";
    std::fs::write(dir_a.path().join("Note.md"), note).unwrap();
    let service_a = start_service(&h, &first, dir_a.path(), "Desktop", None);
    for _ in 0..200 {
        if !h
            .server
            .store()
            .heads(first.vault_id)
            .unwrap()
            .heads
            .is_empty()
        {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    assert!(
        !h.server
            .store()
            .heads(first.vault_id)
            .unwrap()
            .heads
            .is_empty(),
        "the note never reached the server"
    );
    service_a.stop();

    // Restore with the kit and persist the recovery-unwrapped epoch keys,
    // exactly as the desktop host does at restore time.
    let restored_kit =
        RecoveryKit::from_words_with_passphrase(&kit.words().join(" "), PASS).unwrap();
    let restored = recover_with(&h, &restored_kit, PASS).unwrap();
    assert_eq!(restored.vault_id, first.vault_id);
    let seeded = restored.trust.clone().expect("recover seeds trust");
    let (epoch_keys, _advanced) = setup::recover_epoch_keys(
        &h.base,
        restored.vault_id,
        &restored.token,
        &restored_kit,
        &restored.key,
        &seeded,
    )
    .unwrap();
    assert!(
        epoch_keys.contains_key(&epoch),
        "rotated epoch key missing: {epoch_keys:?}"
    );

    let dir_b = tempfile::tempdir().unwrap();
    let service_b = start_service(&h, &restored, dir_b.path(), "Restored", Some(&epoch_keys));
    let mut arrived = None;
    for _ in 0..200 {
        if let Ok(bytes) = std::fs::read(dir_b.path().join("Note.md")) {
            arrived = Some(bytes);
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    service_b.stop();
    assert_eq!(arrived.as_deref(), Some(note.as_slice()));
}

/// Claims a vault whose passphrase opens it as well as its words, as the
/// apps do.
fn claim_with_box(
    h: &Harness,
    kit: &RecoveryKit,
    passphrase: &str,
) -> Result<setup::ServerCredentials, SetupError> {
    let sealed = setup::seal_for_passphrase(&h.base, kit, passphrase, None)?;
    let owner = pkm_sync_native::DeviceSigningKey::from_bytes(kit.owner_signing_secret(""));
    let signing = pkm_sync_native::DeviceSigningKey::generate().unwrap();
    let wrapping = pkm_sync_native::WrappingKey::generate().unwrap();
    let device_id = DeviceId::from_bytes([0xA1; 16]);
    let genesis = owner.sign_create(
        &owner.public_hex(),
        device_id,
        &signing.public_hex(),
        &wrapping.public_hex(),
    );
    setup::first_device_genesis(
        setup::ClaimParams {
            server: h.base.clone(),
            setup_code: h.code.clone(),
            device_name: "Desktop".to_owned(),
            key: kit.server_content_key(""),
            recovery_public: Some(kit.recovery_public("")),
            passphrase: Some(sealed),
        },
        genesis,
        setup::ClaimKeys {
            wrapping,
            signing,
            device_id,
        },
        None,
    )
}

fn restore(
    h: &Harness,
    words: &str,
    passphrase: &str,
) -> Result<setup::ServerCredentials, SetupError> {
    tokio::task::block_in_place(|| {
        setup::restore_vault(&h.base, "Restored", words, passphrase, None)
            .map(|(_, credentials)| credentials)
    })
}

/// The words and the passphrase each open the vault alone; neither has to be
/// right when the other one is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_words_or_the_passphrase_open_the_vault() {
    const PASS: &str = "a synthetic passphrase of words";
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let words = kit.words().join(" ");
    let first = tokio::task::block_in_place(|| claim_with_box(&h, &kit, PASS)).unwrap();
    for (words, passphrase) in [
        (words.as_str(), ""),
        ("", PASS),
        (words.as_str(), PASS),
        (words.as_str(), "another passphrase of words"),
    ] {
        let restored = restore(&h, words, passphrase).unwrap();
        assert_eq!(restored.vault_id, first.vault_id);
        assert_eq!(restored.key.as_bytes(), first.key.as_bytes());
    }
    let foreign = RecoveryKit::generate().words().join(" ");
    for (words, passphrase) in [
        ("", "another passphrase of words"),
        ("", ""),
        (foreign.as_str(), ""),
        ("not a kit", ""),
    ] {
        let refused = restore(&h, words, passphrase).err();
        assert_eq!(refused, Some(SetupError::RecoverRefused));
    }
}

/// A vault made when the passphrase was mixed into the keys keeps needing
/// both, and still opens.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_vault_from_before_still_opens_with_both() {
    const PASS: &str = "old one";
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate_with_passphrase(PASS);
    let words = kit.words().join(" ");
    let first = tokio::task::block_in_place(|| claim_with_passphrase(&h, &kit, ""));
    assert_eq!(restore(&h, &words, PASS).unwrap().vault_id, first.vault_id);
    for (words, passphrase) in [(words.as_str(), ""), ("", PASS), (words.as_str(), "no")] {
        let refused = restore(&h, words, passphrase).err();
        assert_eq!(refused, Some(SetupError::RecoverRefused));
    }
}

/// The passphrase alone also reads what was written after the keys changed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_passphrase_reads_a_rotated_vault() {
    const PASS: &str = "a synthetic passphrase of words";
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let first = tokio::task::block_in_place(|| claim_with_box(&h, &kit, PASS)).unwrap();
    let state_dir = tempfile::tempdir().unwrap();
    let state = FileStateStore::open(state_dir.path()).unwrap();
    state.save_wrapping_key(&first.wrapping_key).unwrap();
    let epoch = tokio::task::block_in_place(|| rotate_once(&h, &first, &state));
    let keys = tokio::task::block_in_place(|| {
        let (kit, restored) = setup::restore_vault(&h.base, "Restored", "", PASS, None).unwrap();
        setup::recover_epoch_keys(
            &h.base,
            restored.vault_id,
            &restored.token,
            &kit,
            &restored.key,
            restored.trust.as_ref().unwrap(),
        )
        .unwrap()
        .0
    });
    assert!(keys.contains_key(&epoch));
}

/// What a stolen server, a guesser or a careless user must not get.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_passphrase_is_checked_and_guessing_is_slowed() {
    let h = Harness::new(Duration::from_secs(300)).await;
    let kit = RecoveryKit::generate();
    let short = tokio::task::block_in_place(|| claim_with_box(&h, &kit, "short")).err();
    assert_eq!(short, Some(SetupError::PassphraseShort));
    tokio::task::block_in_place(|| claim_with_box(&h, &kit, "a synthetic passphrase of words"))
        .unwrap();
    let agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .new_agent();
    let tries = tokio::task::block_in_place(|| {
        (0..12)
            .map(|_| {
                agent
                    .post(format!("{}/v1/recover/passphrase", h.base))
                    .header("Content-Type", "application/json")
                    .send(format!(r#"{{"shown":"{}"}}"#, "ab".repeat(32)))
                    .unwrap()
                    .status()
                    .as_u16()
            })
            .collect::<Vec<_>>()
    });
    assert_eq!(tries, [[404; 10].as_slice(), &[429; 2]].concat());
}
