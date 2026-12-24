//! Setting up serverless sync from an app: the recovery kit and what a
//! device suggests about itself. Adding a device is in [`crate::pair`].
//!
//! Recovery words stay in memory and in the one file the user saves; they
//! are never logged, put in status, or written to app settings.

use std::{
    fs::OpenOptions,
    io::{self, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket},
    path::Path,
};

use pkm_mesh::{InvalidKit, RecoveryKit};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

use crate::{
    discovery,
    state::{MeshState, StateError},
};

/// The UDP port docs/p2p.md uses for LAN discovery.
pub const DISCOVERY_PORT: u16 = 7421;

/// The first header line of a saved recovery kit. It says what the file is,
/// not what is in it.
const KIT_HEADER: &str = "Frostflake device group recovery kit. Keep this file private and safe; it can restore access if devices are lost.";

/// The suggested name of the saved kit on every platform.
pub const KIT_FILE_NAME: &str = "Frostflake recovery kit.txt";

/// The exact bytes of a saved kit: one header line, then the words on one
/// line. Kept apart from the file so an Android content URI can write the
/// same bytes; the words never go through a log or an error message.
pub fn kit_file_bytes(words: &[&str]) -> Vec<u8> {
    format!("{KIT_HEADER}\n{}\n", words.join(" ")).into_bytes()
}

/// A recovery kit made for a new device group, kept in memory until the
/// group exists. It deliberately has no Debug, Display, or Serialize.
pub struct KitDraft {
    kit: RecoveryKit,
    challenge: [usize; 3],
}

impl KitDraft {
    pub fn new() -> Self {
        Self {
            kit: RecoveryKit::generate(),
            challenge: random_challenge(),
        }
    }

    /// Restores an existing kit from its words and optional passphrase.
    /// The derived keys are exactly the ones the kit was made with; a wrong
    /// passphrase derives different ones and the vault refuses them, so no
    /// local check can tell a wrong passphrase from a different kit.
    pub fn restore(words: &str, passphrase: &str) -> Result<Self, InvalidKit> {
        let kit = if passphrase.is_empty() {
            RecoveryKit::from_words(words)?
        } else {
            RecoveryKit::from_words_with_passphrase(words, passphrase)?
        };
        Ok(Self {
            kit,
            challenge: random_challenge(),
        })
    }

    /// A draft whose keys need the words and this passphrase. An empty
    /// passphrase is the ordinary, unprotected kit.
    pub fn new_with_passphrase(passphrase: &str) -> Self {
        if passphrase.is_empty() {
            return Self::new();
        }
        Self {
            kit: RecoveryKit::generate_with_passphrase(passphrase),
            challenge: random_challenge(),
        }
    }

    /// The 24 words, for the screen only.
    pub fn words(&self) -> Vec<&'static str> {
        self.kit.words()
    }

    /// The kit itself, for a restore unwrapping the vault's epoch keys
    /// from their recovery wraps at setup time. Never logged or stored.
    pub fn kit(&self) -> &RecoveryKit {
        &self.kit
    }

    /// Three distinct random positions (0-based, sorted) the user re-types
    /// when they did not save the file. Fixed for this draft.
    pub fn challenge(&self) -> [usize; 3] {
        self.challenge
    }

    /// The key that server sync derives from this kit. It is never printed;
    /// the caller stores it in the system keyring.
    pub fn server_content_key(&self) -> [u8; 32] {
        self.kit.server_content_key("")
    }

    /// The public half of the kit's recovery wrapping key, stored with the
    /// server vault so every rotation can seal an epoch to the kit.
    pub fn recovery_public(&self) -> String {
        self.kit.recovery_public("")
    }

    /// The vault owner signing secret derived from this kit (docs 4.9).
    /// Used only to sign the key-chain genesis at claim or root changes
    /// on restore; never printed or stored long-term.
    pub fn owner_signing_key(&self) -> [u8; 32] {
        self.kit.owner_signing_secret("")
    }

    /// Whether `answers` (in challenge order) match, ignoring case and
    /// surrounding spaces.
    pub fn confirms(&self, answers: &[String]) -> bool {
        if answers.len() != self.challenge.len() {
            return false;
        }
        let words = self.kit.words();
        self.challenge
            .iter()
            .zip(answers)
            .all(|(position, answer)| answer.trim().eq_ignore_ascii_case(words[*position]))
    }

    /// The bytes a save dialog writes, whether the target is a path or an
    /// Android content URI.
    pub fn file_bytes(&self) -> Vec<u8> {
        kit_file_bytes(&self.kit.words())
    }

    /// Saves the words to a new file only the user can read. Refuses an
    /// existing file.
    pub fn save(&self, file: &Path) -> io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut handle = options.open(file)?;
        handle.write_all(&self.file_bytes())?;
        handle.sync_all()
    }

    /// Creates the group's first device in `state_dir` named `name` (root
    /// key with an empty passphrase, as `pkm-mesh create` does).
    pub fn create_group(&self, state_dir: &Path, name: &str) -> Result<MeshState, StateError> {
        MeshState::create_first(state_dir, &self.kit.root_key(""), name)
    }
}

impl Default for KitDraft {
    fn default() -> Self {
        Self::new()
    }
}

fn random_challenge() -> [usize; 3] {
    loop {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).expect("the system random generator works");
        let value = u64::from_be_bytes(bytes);
        let first = (value % 24) as usize;
        let second = ((value / 24) % 24) as usize;
        let third = ((value / (24 * 24)) % 24) as usize;
        if first != second && first != third && second != third {
            let mut positions = [first, second, third];
            positions.sort_unstable();
            return positions;
        }
    }
}

/// What this device can suggest as its name, without a dialog: the machine's
/// own name, shortened and stripped of control characters.
pub fn suggested_device_name() -> String {
    let raw = std::fs::read_to_string("/etc/hostname")
        .ok()
        .or_else(|| std::env::var("HOSTNAME").ok())
        .or_else(|| std::env::var("COMPUTERNAME").ok())
        .unwrap_or_default();
    let mut name = String::new();
    for character in raw.trim().chars() {
        if character.is_control() || name.len() + character.len_utf8() > pkm_mesh::pairing::MAX_NAME
        {
            continue;
        }
        name.push(character);
    }
    if name.trim().is_empty() {
        "This device".to_owned()
    } else {
        name
    }
}

/// This device's addresses on its local networks. A concrete listen host is used as written; an unspecified one uses the
/// address a UDP route to TEST-NET-1 would leave from, without sending a
/// packet. A loopback, unspecified, or failed probe produces no address.
pub(crate) fn addresses_for(host: &str, port: u16) -> Vec<String> {
    if let Ok(ip) = host.parse::<IpAddr>()
        && !ip.is_unspecified()
    {
        return vec![SocketAddr::new(ip, port).to_string()];
    }
    let primary = primary_lan_ip();
    // With a VPN on, the usual route leaves from an address the other device
    // cannot reach, so every local network's address is shown.
    let mut own: Vec<IpAddr> = discovery::networks()
        .into_iter()
        .map(|(address, _)| IpAddr::V4(address))
        .collect();
    if own.is_empty() {
        own.extend(primary);
    }
    own.sort_by_key(|ip| Some(*ip) != primary);
    own.into_iter()
        .map(|ip| SocketAddr::new(ip, port).to_string())
        .collect()
}

pub(crate) fn primary_lan_ip() -> Option<IpAddr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    let ip = socket.local_addr().ok()?.ip();
    if ip.is_unspecified() || ip.is_loopback() {
        return None;
    }
    Some(ip)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_concrete_host_is_shown_as_written() {
        assert_eq!(addresses_for("127.0.0.1", 7421), vec!["127.0.0.1:7421"]);
        assert_eq!(addresses_for("::1", 7421), vec!["[::1]:7421"]);
    }

    #[test]
    fn restoring_a_kit_round_trips_its_derived_keys() {
        let made = KitDraft::new_with_passphrase("a private phrase");
        let words = made.words().join(" ");
        let restored = KitDraft::restore(&words, "a private phrase").expect("the kit restores");
        assert_eq!(restored.server_content_key(), made.server_content_key());
        assert_eq!(restored.recovery_public(), made.recovery_public());
        assert_eq!(restored.owner_signing_key(), made.owner_signing_key());

        let plain = KitDraft::new();
        let plain_words = plain.words().join(" ");
        let restored =
            KitDraft::restore(&plain_words, "").expect("a kit without a passphrase restores");
        assert_eq!(restored.server_content_key(), plain.server_content_key());
        assert_eq!(restored.recovery_public(), plain.recovery_public());
    }

    #[test]
    fn a_wrong_or_missing_passphrase_derives_different_keys() {
        let made = KitDraft::new_with_passphrase("a private phrase");
        let words = made.words().join(" ");
        let wrong = KitDraft::restore(&words, "another phrase").expect("the words still parse");
        assert_ne!(wrong.recovery_public(), made.recovery_public());
        assert_ne!(wrong.server_content_key(), made.server_content_key());
        let missing = KitDraft::restore(&words, "").expect("the words still parse");
        assert_ne!(missing.recovery_public(), made.recovery_public());
    }

    #[test]
    fn kit_file_name_is_stable() {
        assert_eq!(KIT_FILE_NAME, "Frostflake recovery kit.txt");
    }

    #[test]
    fn kit_bytes_have_one_header_line_and_one_word_line() {
        let bytes = kit_file_bytes(&["alpha", "beta", "gamma"]);
        let text = String::from_utf8(bytes).expect("the kit is UTF-8");
        assert_eq!(text, format!("{KIT_HEADER}\nalpha beta gamma\n"));
    }

    #[test]
    fn save_writes_the_same_bytes_and_refuses_to_overwrite() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = dir.path().join(KIT_FILE_NAME);
        let draft = KitDraft::new();
        draft.save(&path).expect("the first save works");
        assert!(
            std::fs::read(&path).expect("the file is readable") == draft.file_bytes(),
            "saved bytes differ from the kit bytes"
        );
        assert!(
            draft.save(&path).is_err(),
            "a second save must not overwrite a kit"
        );
    }
}
