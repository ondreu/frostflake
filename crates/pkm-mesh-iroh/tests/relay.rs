//! Two devices that know only each other's key and the user's own relay
//! (here one on this machine, with its own certificate as the CA) find
//! each other and sync.

use std::net::Ipv4Addr;

use iroh_relay::server::{
    CertConfig, QuicConfig, RelayConfig, RelayUrls, Server, ServerConfig, TlsConfig,
    testing::self_signed_tls_certs_and_config,
};
use pkm_mesh::{
    Device, RecoveryKit, connect,
    session::{NoSave, run},
};
use pkm_mesh_iroh::{Address, Node, Relay};

/// The user's own relay, as `iroh-relay` would run on their NAS.
fn own_relay(runtime: &tokio::runtime::Runtime) -> (Server, Relay) {
    runtime.block_on(async {
        let (certs, server_config) = self_signed_tls_certs_and_config();
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let tls =
            TlsConfig::from_https_listener(listener, CertConfig::Manual { server_config }).unwrap();
        let url = format!("https://{}", tls.https_bind_addr);
        let mut relay = RelayConfig::new((Ipv4Addr::LOCALHOST, 0));
        relay.tls = Some(tls);
        relay.relay_urls = Some(RelayUrls::new([url.parse().unwrap()]).unwrap());
        let mut config = ServerConfig::default();
        config.relay = Some(relay);
        config.quic = Some(QuicConfig::new((Ipv4Addr::LOCALHOST, 0)));
        let server = Server::spawn(config).await.unwrap();
        let ca = certs.iter().map(|cert| cert.to_vec()).collect();
        (
            server,
            Relay {
                url: url.parse().unwrap(),
                ca,
            },
        )
    })
}

#[test]
fn devices_that_know_only_keys_and_their_own_relay_sync() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let (_server, relay) = own_relay(&runtime);

    let root = RecoveryKit::generate().root_key("pass");
    let mut desktop = Device::first(&root, "Desktop");
    let mut phone = Device::joining(desktop.roster.create_op().clone()).unwrap();
    desktop.approve(phone.member_key(), "Phone").unwrap();
    connect(&mut desktop, &mut phone, None).unwrap();
    desktop
        .replica
        .write("Plan.md", Some(b"reached through the relay\n".to_vec()));

    let bind = "127.0.0.1:0".parse().unwrap();
    let node_d = Node::bind(desktop.key.secret(), bind, Some(relay.clone())).unwrap();
    let node_p = Node::bind(phone.key.secret(), bind, Some(relay.clone())).unwrap();
    // The phone is dialed by its key from the membership list and the
    // relay: no address of the phone is given.
    let to = Address {
        key: phone.member_key().0,
        relay: Some(relay.url.clone()),
        direct: Vec::new(),
    };
    let (first, second) = std::thread::scope(|scope| {
        let phone = &mut phone;
        let node_p = &node_p;
        let responder = scope.spawn(move || {
            let (mut conn, peer) = node_p.accept().unwrap();
            let outcome = run(phone, &mut NoSave, &mut conn, false);
            conn.finish();
            (outcome, peer)
        });
        let mut conn = node_d.connect(&to).expect("dial by key through the relay");
        let first = run(&mut desktop, &mut NoSave, &mut conn, true);
        conn.finish();
        (first, responder.join().unwrap())
    });
    first.unwrap();
    let (second, peer) = second;
    second.unwrap();
    assert_eq!(peer, desktop.member_key().0);
    assert_eq!(
        phone.replica.view().get("Plan.md").map(Vec::as_slice),
        Some(&b"reached through the relay\n"[..])
    );
    node_d.close();
    node_p.close();
}

#[test]
fn a_relay_with_a_certificate_from_another_ca_is_not_used() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let (_server, relay) = own_relay(&runtime);
    let (_, other) = own_relay(&runtime);
    // Trusting the other relay's certificate only.
    let wrong = Relay {
        url: relay.url.clone(),
        ca: other.ca,
    };
    let root = RecoveryKit::generate().root_key("pass");
    let desktop = Device::first(&root, "Desktop");
    let phone = Device::joining(desktop.roster.create_op().clone()).unwrap();
    let bind = "127.0.0.1:0".parse().unwrap();
    let node_d = Node::bind(desktop.key.secret(), bind, Some(wrong)).unwrap();
    let node_p = Node::bind(phone.key.secret(), bind, Some(relay.clone())).unwrap();
    let to = Address {
        key: phone.member_key().0,
        relay: Some(relay.url.clone()),
        direct: Vec::new(),
    };
    let started = std::time::Instant::now();
    assert!(node_d.connect(&to).is_err());
    assert!(started.elapsed().as_secs() < 60);
    drop(node_p);
}
