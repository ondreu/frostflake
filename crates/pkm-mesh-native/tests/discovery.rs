//! LAN discovery datagrams: only the same vault's other processes are
//! heard, and the tag gives nothing stable away.

use pkm_mesh_native::discovery::{DATAGRAM, decode, encode, tag};

const VAULT: &str = "6a1f00aa";

#[test]
fn another_process_of_the_same_vault_is_heard_with_its_port() {
    let datagram = encode(1, &tag(VAULT, 500), 40123);
    assert_eq!(decode(&datagram, 2, VAULT, 500), Some(40123));
    // Clocks differ: the hour before and after still count.
    assert_eq!(decode(&datagram, 2, VAULT, 501), Some(40123));
    assert_eq!(decode(&datagram, 2, VAULT, 499), Some(40123));
}

#[test]
fn own_datagrams_other_vaults_old_tags_and_noise_are_ignored() {
    let datagram = encode(1, &tag(VAULT, 500), 40123);
    assert_eq!(decode(&datagram, 1, VAULT, 500), None, "own");
    assert_eq!(decode(&datagram, 2, "other", 500), None, "other vault");
    assert_eq!(decode(&datagram, 2, VAULT, 502), None, "two hours old");
    assert_eq!(decode(&datagram[..DATAGRAM - 1], 2, VAULT, 500), None);
    let mut changed = datagram;
    changed[20] ^= 1;
    assert_eq!(decode(&changed, 2, VAULT, 500), None, "changed tag");
    let mut version = datagram;
    version[8] = 9;
    assert_eq!(decode(&version, 2, VAULT, 500), None, "unknown version");
}

#[test]
fn the_tag_changes_every_hour_and_differs_between_vaults() {
    assert_ne!(tag(VAULT, 500), tag(VAULT, 501));
    assert_ne!(tag(VAULT, 500), tag("other", 500));
    // The vault's identity does not appear in the datagram.
    let datagram = encode(1, &tag(VAULT, 500), 40123);
    assert!(!datagram.windows(VAULT.len()).any(|w| w == VAULT.as_bytes()));
}
