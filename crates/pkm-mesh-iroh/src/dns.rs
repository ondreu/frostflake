//! Names are looked up the way every other program on the device does it.
//!
//! iroh brings a resolver of its own, which reads the system's DNS servers
//! and asks them itself. That failed for relays at home in two ways: a
//! router that knows the relay's name but refuses the question for an IPv6
//! address made the relay "unreachable", and on Android the app may not read
//! the DNS servers, so public ones were asked, which do not know a name that
//! only the home network has.

use std::{
    collections::BTreeMap,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs},
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use iroh::dns::{BoxIter, DnsError, Resolver, TxtRecordData};

type Lookup<T> = std::pin::Pin<Box<dyn Future<Output = Result<BoxIter<T>, DnsError>> + Send>>;
type Known = Arc<Mutex<BTreeMap<String, (Instant, Vec<IpAddr>)>>>;

/// How long an answer is used again. iroh gives up on a lookup after three
/// seconds and tries again; an answer that takes longer is ready then.
const KEEP: Duration = Duration::from_secs(60);

#[derive(Debug, Default)]
pub(crate) struct SystemDns {
    known: Known,
}

/// Every address of `host`; none when the system finds none.
async fn addresses(known: Known, host: String) -> Vec<IpAddr> {
    let fresh = |known: &Known, host: &str| {
        let known = known.lock().unwrap_or_else(PoisonError::into_inner);
        let (at, found) = known.get(host)?;
        (at.elapsed() < KEEP).then(|| found.clone())
    };
    if let Some(found) = fresh(&known, &host) {
        return found;
    }
    tokio::task::spawn_blocking(move || {
        let found: Vec<IpAddr> = (host.as_str(), 0)
            .to_socket_addrs()
            .map(|all| all.map(|address| address.ip()).collect())
            .unwrap_or_default();
        if !found.is_empty() {
            known
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(host, (Instant::now(), found.clone()));
        }
        found
    })
    .await
    .unwrap_or_default()
}

impl Resolver for SystemDns {
    fn lookup_ipv4(&self, host: String) -> Lookup<Ipv4Addr> {
        let known = Arc::clone(&self.known);
        Box::pin(async move {
            let found = addresses(known, host).await;
            Ok(Box::new(found.into_iter().filter_map(|ip| match ip {
                IpAddr::V4(ip) => Some(ip),
                IpAddr::V6(_) => None,
            })) as BoxIter<_>)
        })
    }

    fn lookup_ipv6(&self, host: String) -> Lookup<Ipv6Addr> {
        let known = Arc::clone(&self.known);
        Box::pin(async move {
            let found = addresses(known, host).await;
            Ok(Box::new(found.into_iter().filter_map(|ip| match ip {
                IpAddr::V6(ip) => Some(ip),
                IpAddr::V4(_) => None,
            })) as BoxIter<_>)
        })
    }

    /// Only iroh's own directory of devices uses these, and it is off.
    fn lookup_txt(&self, _host: String) -> Lookup<TxtRecordData> {
        Box::pin(async { Ok(Box::new(std::iter::empty()) as BoxIter<_>) })
    }

    fn clear_cache(&self) {
        self.known
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
    }

    fn reset(&self) -> Box<dyn Resolver> {
        Box::new(Self::default())
    }
}
