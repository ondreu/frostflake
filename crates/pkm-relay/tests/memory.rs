//! Devices that send much to devices that read slowly fill the queues of
//! `iroh-relay`. The open relay must stay under its memory limit then, and
//! serve again afterwards.

use std::{
    net::{Ipv4Addr, SocketAddr, TcpListener},
    num::NonZeroU32,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

use futures_util::{SinkExt, StreamExt};
use iroh_base::{EndpointId, SecretKey};
use iroh_dns::dns::DnsResolver;
use iroh_relay::{
    client::{Client, ClientBuilder},
    protos::relay::{ClientToRelayMsg, RelayToClientMsg},
    tls::{CaTlsConfig, default_provider},
};
use pkm_relay::{Counted, Limits, start_open};
use tokio::time::{Instant, sleep, timeout};

#[global_allocator]
static MEMORY: Counted = Counted;

const MB: usize = 1 << 20;
const PAIRS: u8 = 16;
const LIMIT: usize = 16 * MB;

async fn device(url: &str, key: &SecretKey) -> Option<Client> {
    let tls = CaTlsConfig::embedded()
        .client_config(default_provider())
        .unwrap();
    ClientBuilder::new(
        url.parse::<iroh_base::RelayUrl>().unwrap(),
        key.clone(),
        DnsResolver::new(),
    )
    .tls_client_config(tls)
    .connect()
    .await
    .ok()
}

fn packet(to: EndpointId, size: usize) -> ClientToRelayMsg {
    ClientToRelayMsg::Datagrams {
        dst_endpoint_id: to,
        datagrams: vec![7u8; size].into(),
    }
}

/// The most memory held while the queues are being filled, and whether a
/// device was disconnected; then two new devices must reach each other.
async fn fill(memory: usize) -> (usize, bool) {
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let listen = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let url = format!("http://{listen}/");
    let limits = Limits {
        total: 40,
        each: 40,
        bytes_per_second: NonZeroU32::new(8 << 20).unwrap(),
        burst: NonZeroU32::new(256 << 10).unwrap(),
        memory,
    };
    let server = start_open(listen, &url, limits, Vec::new()).await.unwrap();
    let cut = Arc::new(AtomicBool::new(false));
    let mut work = Vec::new();
    for pair in 0..PAIRS {
        let slow = SecretKey::from_bytes(&[100 + pair; 32]);
        let to = slow.public();
        let mut reader = device(&url, &slow).await.unwrap();
        let mut writer = device(&url, &SecretKey::from_bytes(&[1 + pair; 32]))
            .await
            .unwrap();
        let gone = cut.clone();
        work.push(tokio::spawn(async move {
            // Slowly, but enough that no write to it times out.
            while let Some(Ok(_)) = reader.next().await {
                sleep(Duration::from_millis(50)).await;
            }
        }));
        work.push(tokio::spawn(async move {
            while writer.send(packet(to, 60_000)).await.is_ok() {}
            gone.store(true, Ordering::Relaxed);
        }));
    }
    let most = AtomicUsize::new(0);
    let end = Instant::now() + Duration::from_secs(6);
    while Instant::now() < end {
        most.fetch_max(Counted::held(), Ordering::Relaxed);
        sleep(Duration::from_millis(2)).await;
    }
    for task in work {
        task.abort();
    }
    let (a, b) = (
        SecretKey::from_bytes(&[201; 32]),
        SecretKey::from_bytes(&[202; 32]),
    );
    timeout(Duration::from_secs(15), async {
        loop {
            let (Some(mut from), Some(mut to)) = (device(&url, &a).await, device(&url, &b).await)
            else {
                sleep(Duration::from_millis(100)).await;
                continue;
            };
            if from.send(packet(b.public(), 100)).await.is_err() {
                continue;
            }
            if let Ok(Some(Ok(RelayToClientMsg::Datagrams { .. }))) =
                timeout(Duration::from_secs(1), to.next()).await
            {
                break;
            }
        }
    })
    .await
    .expect("the relay serves again");
    server.shutdown().await.unwrap();
    println!("held at most {} MB", most.load(Ordering::Relaxed) / MB);
    (most.into_inner(), cut.load(Ordering::Relaxed))
}

#[test]
fn slow_readers_cannot_fill_an_open_relay() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    // Every connection can add its burst and 50 ms of sending between two
    // looks; the test's own devices are counted too.
    let room = 2 * PAIRS as usize * (MB / 4 + 8 * MB / 20) + 8 * MB;
    let (most, cut) = runtime.block_on(fill(LIMIT));
    assert!(cut, "the queues reached the limit");
    assert!(most < LIMIT + room, "held {} MB", most / MB);
    // The same without a limit goes past it: the load above is a real one.
    let (most, _) = runtime.block_on(fill(usize::MAX));
    assert!(most > LIMIT + room, "held only {} MB", most / MB);
}
