//! Finding the vault's other devices on the local network.
//!
//! A running device broadcasts a small UDP datagram every few seconds:
//! a fixed prefix, a random number for this process (so it ignores its own
//! datagrams), a tag, and the TCP port it accepts sessions on. The tag is
//! the SHA-256 of the vault's identity and the current hour, cut to 16
//! bytes: devices of the same vault recognize it, everyone else on the
//! network sees random bytes that change every hour and cannot tell which
//! vault, or whether two datagrams in different hours come from the same
//! one. Hearing a tag proves nothing: the session that follows checks the
//! device keys and membership as always.

use std::{
    net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket},
    time::{SystemTime, UNIX_EPOCH},
};

use sha2::{Digest, Sha256};

const PREFIX: &[u8; 8] = b"pkm-mesh";
const VERSION: u8 = 1;
/// Prefix, version, instance, tag, port.
pub const DATAGRAM: usize = 8 + 1 + 8 + 16 + 2;

/// The hour since the Unix epoch, which the tag changes with.
pub fn hour_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs() / 3600)
}

/// The tag for a vault (its create operation's id, as hex) in an hour.
pub fn tag(vault: &str, hour: u64) -> [u8; 16] {
    let mut hash = Sha256::new();
    hash.update(b"pkm-mesh discovery v1\0");
    hash.update(vault.as_bytes());
    hash.update(hour.to_be_bytes());
    hash.finalize()[..16].try_into().expect("16 of 32 bytes")
}

pub fn encode(instance: u64, tag: &[u8; 16], port: u16) -> [u8; DATAGRAM] {
    let mut out = [0u8; DATAGRAM];
    out[..8].copy_from_slice(PREFIX);
    out[8] = VERSION;
    out[9..17].copy_from_slice(&instance.to_be_bytes());
    out[17..33].copy_from_slice(tag);
    out[33..].copy_from_slice(&port.to_be_bytes());
    out
}

/// A datagram from another process of the same vault, made this hour or
/// the one before (clocks differ a little): the port it accepts sessions
/// on. Anything else is `None`.
pub fn decode(datagram: &[u8], instance: u64, vault: &str, hour: u64) -> Option<u16> {
    if datagram.len() != DATAGRAM || &datagram[..8] != PREFIX || datagram[8] != VERSION {
        return None;
    }
    if datagram[9..17] == instance.to_be_bytes() {
        return None;
    }
    let got = &datagram[17..33];
    let known = [hour, hour.saturating_sub(1), hour.saturating_add(1)];
    if !known.iter().any(|&hour| tag(vault, hour) == got) {
        return None;
    }
    Some(u16::from_be_bytes([datagram[33], datagram[34]]))
}

/// A socket that hears broadcasts on `port` alongside other processes on
/// the same machine, and can send them.
pub fn socket(port: u16) -> std::io::Result<UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    socket.set_reuse_address(true)?;
    #[cfg(all(unix, not(any(target_os = "solaris", target_os = "illumos"))))]
    socket.set_reuse_port(true)?;
    socket.set_broadcast(true)?;
    socket.bind(&SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port)).into())?;
    Ok(socket.into())
}

/// This device's local networks: its address and the broadcast address of
/// each. Tunnels and single-address links have nobody to call to.
pub fn networks() -> Vec<(Ipv4Addr, Ipv4Addr)> {
    local(|net| (net.addr(), net.broadcast()))
}

fn local<T>(read: impl Fn(&netdev::ipnet::Ipv4Net) -> T) -> Vec<T> {
    netdev::get_interfaces()
        .iter()
        .filter(|found| found.is_up() && !found.is_loopback() && !found.is_point_to_point())
        .filter(|found| !found.is_tun())
        .flat_map(|found| found.ipv4.iter())
        .filter(|net| net.prefix_len() <= 30)
        .map(read)
        .collect()
}

/// Whether a datagram to `to` reaches every device there.
pub fn is_broadcast(to: SocketAddr) -> bool {
    matches!(to, SocketAddr::V4(to) if to.ip().octets()[3] == 255)
}

/// Where a datagram meant for `to` goes. The system sends one for
/// 255.255.255.255 to a single network, which with a VPN on is the tunnel,
/// so each local network is called by its own address too.
pub fn targets(to: SocketAddr) -> Vec<SocketAddr> {
    let mut all = vec![to];
    if to.ip() == Ipv4Addr::BROADCAST {
        all.extend(
            networks()
                .into_iter()
                .map(|(_, broadcast)| SocketAddr::from((broadcast, to.port()))),
        );
    }
    all.dedup();
    all
}

/// Sends `packet` to every target of `to`; an error only when none took it.
pub fn send(socket: &UdpSocket, packet: &[u8], to: SocketAddr) -> std::io::Result<()> {
    let mut failed = None;
    let mut sent = false;
    for target in targets(to) {
        match socket.send_to(packet, target) {
            Ok(_) => sent = true,
            Err(error) => failed = Some(error),
        }
    }
    match failed {
        Some(error) if !sent => Err(error),
        _ => Ok(()),
    }
}

/// Every other address on this device's local networks, for routers that
/// pass no broadcasts. Of a network with more than 254 addresses only the
/// 254 around this device are tried.
pub fn neighbours() -> Vec<Ipv4Addr> {
    let own = local(|net| (net.addr(), net.network(), net.broadcast()));
    let mut all: Vec<Ipv4Addr> = own
        .iter()
        .flat_map(|&(address, first, last)| around(address, first, last))
        .collect();
    all.sort_unstable();
    all.dedup();
    all.retain(|address| own.iter().all(|(mine, ..)| mine != address));
    all
}

/// The usable addresses between `first` and `last` that share the first
/// three numbers with `address`.
fn around(address: Ipv4Addr, first: Ipv4Addr, last: Ipv4Addr) -> impl Iterator<Item = Ipv4Addr> {
    let [address, first, last] = [address, first, last].map(u32::from);
    let from = first.max(address & !0xff);
    let to = last.min(address | 0xff);
    (from + 1..to).map(Ipv4Addr::from)
}

/// Sends `packet` to `port` on each of [`neighbours`]; true when at least
/// one left this device.
pub fn sweep(socket: &UdpSocket, packet: &[u8], port: u16) -> bool {
    let mut sent = false;
    for address in neighbours() {
        sent |= socket.send_to(packet, (address, port)).is_ok();
    }
    sent
}

/// Whether a tunnel (a VPN) is up here. It may keep this device off its own
/// local network.
pub fn tunnel() -> bool {
    netdev::get_interfaces().iter().any(|found| {
        found.is_up()
            && !found.is_loopback()
            && (found.is_tun() || found.is_point_to_point())
            && !(found.ipv4.is_empty() && found.ipv6.is_empty())
    })
}

/// A random number for this process.
pub fn instance() -> u64 {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).expect("the system random generator works");
    u64::from_be_bytes(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// With a VPN on, 255.255.255.255 leaves through the tunnel only.
    #[test]
    fn a_call_to_everyone_goes_to_each_local_network() {
        let to = targets(SocketAddr::from((Ipv4Addr::BROADCAST, 7421)));
        assert_eq!(to[0], SocketAddr::from((Ipv4Addr::BROADCAST, 7421)));
        for (address, broadcast) in networks() {
            assert!(!address.is_loopback());
            assert!(to.contains(&SocketAddr::from((broadcast, 7421))));
        }
        let one = SocketAddr::from(([127, 0, 0, 1], 7421));
        assert_eq!(targets(one), [one]);
        assert!(is_broadcast(to[0]) && !is_broadcast(one));
    }

    /// Regression (fuzz, noise_framing target): `hour + 1` overflowed
    /// in debug builds when hour == u64::MAX. The neighbouring-hour
    /// set must saturate instead of panicking on untrusted hour input.
    #[test]
    fn the_neighbours_are_the_whole_network_up_to_254() {
        let count = |address: [u8; 4], first: [u8; 4], last: [u8; 4]| {
            let all: Vec<_> = around(address.into(), first.into(), last.into()).collect();
            (
                all.len(),
                all[0].octets()[3],
                all[all.len() - 1].octets()[3],
            )
        };
        assert_eq!(
            count([192, 168, 1, 200], [192, 168, 1, 0], [192, 168, 1, 255]),
            (254, 1, 254)
        );
        assert_eq!(
            count([10, 0, 7, 9], [10, 0, 0, 0], [10, 0, 255, 255]),
            (254, 1, 254)
        );
        assert_eq!(
            count([10, 0, 0, 130], [10, 0, 0, 128], [10, 0, 0, 159]),
            (30, 129, 158)
        );
    }

    #[test]
    fn decode_at_max_hour_does_not_overflow() {
        let vault = "vaulttest";
        let good = encode(42, &tag(vault, u64::MAX), 7421);
        assert_eq!(decode(&good, 7, vault, u64::MAX), Some(7421));
        // A datagram for MAX-1 still matches at MAX (previous hour).
        let prev = encode(43, &tag(vault, u64::MAX - 1), 7422);
        assert_eq!(decode(&prev, 7, vault, u64::MAX), Some(7422));
        // Foreign vault still refused at the boundary.
        let foreign = encode(44, &tag("other", u64::MAX), 7423);
        assert_eq!(decode(&foreign, 7, vault, u64::MAX), None);
    }
}
