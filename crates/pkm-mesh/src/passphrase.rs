//! Opening a vault with a passphrase instead of its 24 recovery words
//! (docs/crypto.md 4.12).
//!
//! The vault's keys come from the words alone. The passphrase opens a box
//! that holds the words' 256 bits. The box lies on the sync server, which
//! hands it only to who can show that they know the passphrase, and which
//! cannot open it: one slow derivation gives two independent halves, one
//! shown to the server and one that never leaves the device.

use argon2::{Algorithm, Argon2, Version};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::membership::{Argon2Params, RecoveryKit};

/// A guess costs a stolen server only its own time, so a short passphrase is
/// refused.
pub const MIN_PASSPHRASE: usize = 16;

const LABEL: &[u8] = b"frostflake passphrase box 1";
const NONCE: usize = 24;
/// The nonce, the 32 sealed bytes and their tag.
pub const BOX_BYTES: usize = NONCE + 32 + 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TooShort;

/// What a passphrase gives for one server. It has no `Debug`, so it cannot be
/// printed by accident.
pub struct PassphraseKey {
    show: [u8; 32],
    open: Zeroizing<[u8; 32]>,
    /// Long enough to protect a new vault. A short one may still look for a
    /// box, which then is not there.
    seals: Result<(), TooShort>,
}

/// Spaces at the ends come from typing and copying, not from the passphrase.
fn clean(passphrase: &str) -> &str {
    passphrase.trim()
}

/// Whether the passphrase is long enough to protect a new vault.
pub fn check_passphrase(passphrase: &str) -> Result<(), TooShort> {
    if clean(passphrase).chars().count() < MIN_PASSPHRASE {
        return Err(TooShort);
    }
    Ok(())
}

impl PassphraseKey {
    /// `salt` is the server's own, the same for all its vaults: a new device
    /// knows nothing but the passphrase.
    pub fn derive(passphrase: &str, salt: &[u8; 32]) -> Self {
        Self::derive_with(passphrase, salt, Argon2Params::PRODUCTION)
    }

    #[doc(hidden)]
    pub fn derive_with(passphrase: &str, salt: &[u8; 32], params: Argon2Params) -> Self {
        let mut slow = Zeroizing::new([0u8; 64]);
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params.params())
            .hash_password_into(clean(passphrase).as_bytes(), salt, &mut slow[..])
            .expect("the documented output length fits the buffer");
        let half = |label: &[u8]| -> [u8; 32] {
            let mut hasher = Sha256::new();
            hasher.update(LABEL);
            hasher.update(label);
            hasher.update(&slow[..]);
            hasher.finalize().into()
        };
        Self {
            show: half(b"\0show\0"),
            open: Zeroizing::new(half(b"\0open\0")),
            seals: check_passphrase(passphrase),
        }
    }

    /// The half shown to the server, 64 lowercase hex digits. It finds the
    /// box and does not open it.
    pub fn shown(&self) -> String {
        self.show.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    /// Puts the kit's words into a box this passphrase opens. Every way to
    /// make a box ends here, so a short passphrase is refused here.
    pub fn seal(&self, kit: &RecoveryKit) -> Result<Vec<u8>, TooShort> {
        self.seals?;
        let mut nonce = [0u8; NONCE];
        getrandom::fill(&mut nonce).expect("the system random generator works");
        let entropy = kit.entropy();
        let sealed = self
            .cipher()
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &entropy,
                    aad: LABEL,
                },
            )
            .expect("32 bytes can be sealed");
        Ok([&nonce[..], &sealed].concat())
    }

    /// The kit in the box, or `None` when it is not this passphrase's.
    pub fn open(&self, sealed: &[u8]) -> Option<RecoveryKit> {
        if sealed.len() != BOX_BYTES {
            return None;
        }
        let (nonce, sealed) = sealed.split_at(NONCE);
        let entropy = self
            .cipher()
            .decrypt(
                XNonce::from_slice(nonce),
                Payload {
                    msg: sealed,
                    aad: LABEL,
                },
            )
            .ok()
            .map(Zeroizing::new)?;
        RecoveryKit::from_entropy(&entropy).ok()
    }

    fn cipher(&self) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new_from_slice(&self.open[..]).expect("32 bytes are a key")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SALT: [u8; 32] = [7; 32];

    fn key(passphrase: &str, salt: &[u8; 32]) -> PassphraseKey {
        PassphraseKey::derive_with(passphrase, salt, Argon2Params::for_test())
    }

    #[test]
    fn the_passphrase_and_the_words_open_the_same_kit() {
        let kit = RecoveryKit::generate();
        let sealed = key("four plain words here", &SALT).seal(&kit).unwrap();
        assert_eq!(sealed.len(), BOX_BYTES);
        // Typed again, with the space a phone's keyboard adds.
        let opened = key(" four plain words here ", &SALT).open(&sealed).unwrap();
        let words = RecoveryKit::from_words(&kit.words().join(" ")).unwrap();
        for same in [&opened, &words] {
            assert_eq!(same.server_content_key(""), kit.server_content_key(""));
            assert_eq!(same.owner_signing_secret(""), kit.owner_signing_secret(""));
            assert_eq!(same.recovery_public(""), kit.recovery_public(""));
        }
    }

    #[test]
    fn another_passphrase_salt_or_box_opens_nothing() {
        let kit = RecoveryKit::generate();
        let right = key("four plain words here", &SALT);
        let sealed = right.seal(&kit).unwrap();
        assert!(key("four plain words hers", &SALT).open(&sealed).is_none());
        assert!(
            key("four plain words here", &[8; 32])
                .open(&sealed)
                .is_none()
        );
        for at in [0, NONCE, BOX_BYTES - 1] {
            let mut changed = sealed.clone();
            changed[at] ^= 1;
            assert!(right.open(&changed).is_none(), "{at}");
        }
        assert!(right.open(&sealed[1..]).is_none());
        assert!(right.open(&[]).is_none());
        assert_ne!(sealed, right.seal(&kit).unwrap(), "a nonce is used once");
    }

    #[test]
    fn what_the_server_sees_does_not_open_the_box() {
        let kit = RecoveryKit::generate();
        let right = key("four plain words here", &SALT);
        let server = PassphraseKey {
            show: right.show,
            open: Zeroizing::new(right.show),
            seals: Ok(()),
        };
        assert!(server.open(&right.seal(&kit).unwrap()).is_none());
    }

    #[test]
    fn a_short_passphrase_is_refused() {
        assert_eq!(check_passphrase("fifteen letters"), Err(TooShort));
        assert_eq!(check_passphrase("   fifteen letters   "), Err(TooShort));
        assert_eq!(check_passphrase("sixteen letters!"), Ok(()));
        let seal = |passphrase| key(passphrase, &SALT).seal(&RecoveryKit::generate());
        assert_eq!(seal("fifteen letters"), Err(TooShort));
        assert_eq!(seal("   fifteen letters   "), Err(TooShort));
        assert!(seal("sixteen letters!").is_ok());
    }
}
