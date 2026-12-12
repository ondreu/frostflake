//! The device's long-term X25519 key for wrapping epoch keys.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use getrandom::Error;
use pkm_sync::{DeviceId, Epochs, KeyEpoch, KeyRing, VaultId, VaultKey, engine::SyncError};

use crate::chain_trust::PinnedTrust;
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroize;

const WRAP_LABEL: &[u8] = b"pkm-sync/wrap/v1\0";
const WRAP_OVERHEAD: usize = 32 + 24 + 32 + 16;

/// A device wrapping secret. It has no `Debug` or `Display`, so it cannot be
/// printed by accident.
#[derive(Clone)]
pub struct WrappingKey {
    secret: [u8; 32],
}

#[cfg(test)]
static ZEROIZED_DROPS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

impl Drop for WrappingKey {
    fn drop(&mut self) {
        self.secret.zeroize();
        #[cfg(test)]
        ZEROIZED_DROPS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
}

impl WrappingKey {
    pub fn generate() -> Result<Self, Error> {
        let mut secret = [0u8; 32];
        getrandom::fill(&mut secret)?;
        Ok(Self { secret })
    }

    pub fn from_bytes(secret: [u8; 32]) -> Self {
        Self { secret }
    }

    pub fn to_hex(&self) -> String {
        self.secret
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    pub fn from_hex(text: &str) -> Option<Self> {
        if text.len() != 64 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let mut secret = [0u8; 32];
        for (index, byte) in secret.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
        }
        Some(Self { secret })
    }

    pub fn public_hex(&self) -> String {
        let secret = StaticSecret::from(self.secret);
        PublicKey::from(&secret)
            .as_bytes()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// Wraps a 32-byte epoch key for `recipient_public_hex`, bound to `epoch`.
    /// The result is ephemeral public, nonce, and ciphertext, base64.
    pub fn wrap_for(
        &self,
        recipient_public_hex: &str,
        epoch: KeyEpoch,
        epoch_key: &[u8; 32],
    ) -> Result<String, String> {
        let recipient = public_from_hex(recipient_public_hex)?;
        let mut seed = [0u8; 32];
        getrandom::fill(&mut seed).map_err(|error| error.to_string())?;
        let ephemeral = StaticSecret::from(seed);
        let ephemeral_public = PublicKey::from(&ephemeral);
        let shared = ephemeral.diffie_hellman(&recipient);
        let key = derive_key(
            shared.as_bytes(),
            ephemeral_public.as_bytes(),
            recipient.as_bytes(),
            epoch,
        );
        let mut nonce = [0u8; 24];
        getrandom::fill(&mut nonce).map_err(|error| error.to_string())?;
        let cipher = XChaCha20Poly1305::new_from_slice(&key)
            .map_err(|_| "wrapping key length".to_string())?;
        let aad = aad(epoch);
        let sealed = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: epoch_key,
                    aad: &aad,
                },
            )
            .map_err(|_| "wrapping failed".to_string())?;
        let mut out = Vec::with_capacity(WRAP_OVERHEAD);
        out.extend_from_slice(ephemeral_public.as_bytes());
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&sealed);
        Ok(STANDARD.encode(out))
    }

    /// Wraps with a fixed ephemeral secret and nonce, for known-answer
    /// tests. Production `wrap_for` draws both from the OS RNG; this seam
    /// exists so a test can pin the exact sealed bytes.
    pub fn wrap_with_ephemeral_for_test(
        &self,
        recipient_public_hex: &str,
        epoch: KeyEpoch,
        epoch_key: &[u8; 32],
        ephemeral_secret: [u8; 32],
        nonce: [u8; 24],
    ) -> Result<String, String> {
        let recipient = public_from_hex(recipient_public_hex)?;
        let ephemeral = StaticSecret::from(ephemeral_secret);
        let ephemeral_public = PublicKey::from(&ephemeral);
        let shared = ephemeral.diffie_hellman(&recipient);
        let key = derive_key(
            shared.as_bytes(),
            ephemeral_public.as_bytes(),
            recipient.as_bytes(),
            epoch,
        );
        let cipher = XChaCha20Poly1305::new_from_slice(&key)
            .map_err(|_| "wrapping key length".to_string())?;
        let aad = aad(epoch);
        let sealed = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: epoch_key,
                    aad: &aad,
                },
            )
            .map_err(|_| "wrapping failed".to_string())?;
        let mut out = Vec::with_capacity(WRAP_OVERHEAD);
        out.extend_from_slice(ephemeral_public.as_bytes());
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&sealed);
        Ok(STANDARD.encode(out))
    }

    /// Opens a wrap made for this device. A wrong device, epoch, or damaged
    /// bytes fail with one plain error, never a panic.
    pub fn unwrap(&self, sealed: &str, epoch: KeyEpoch) -> Result<VaultKey, String> {
        let bytes = STANDARD
            .decode(sealed)
            .map_err(|_| "invalid wrap".to_string())?;
        if bytes.len() < WRAP_OVERHEAD || bytes.len() > WRAP_OVERHEAD + 32 {
            return Err("invalid wrap".into());
        }
        let ephemeral_bytes: [u8; 32] = bytes[..32]
            .try_into()
            .map_err(|_| "invalid wrap".to_string())?;
        let nonce: [u8; 24] = bytes[32..56]
            .try_into()
            .map_err(|_| "invalid wrap".to_string())?;
        let ephemeral = PublicKey::from(ephemeral_bytes);
        let secret = StaticSecret::from(self.secret);
        let shared = secret.diffie_hellman(&ephemeral);
        let own_public = PublicKey::from(&secret);
        let key = derive_key(
            shared.as_bytes(),
            ephemeral.as_bytes(),
            own_public.as_bytes(),
            epoch,
        );
        let cipher =
            XChaCha20Poly1305::new_from_slice(&key).map_err(|_| "invalid wrap".to_string())?;
        let aad = aad(epoch);
        let opened = cipher
            .decrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &bytes[56..],
                    aad: &aad,
                },
            )
            .map_err(|_| "the wrap is not for this device or epoch".to_string())?;
        let key: [u8; 32] = opened.try_into().map_err(|_| "invalid wrap".to_string())?;
        Ok(VaultKey::from_bytes(key))
    }
}

/// Wraps every canonical epoch key this device holds for a new device's
/// wrapping public key, as `(epoch, sealed)` pairs for the approval request.
/// An epoch this device has no wrap for stops with an error: the new device
/// could not read it, so approving would hand it an incomplete keyring.
pub fn wraps_for_new_device(
    wrapping: &WrappingKey,
    epochs: &Epochs,
    recipient_public_hex: &str,
) -> Result<Vec<(String, String)>, String> {
    let mut wraps = Vec::with_capacity(epochs.epochs.len());
    for info in &epochs.epochs {
        let sealed = info
            .wrapped
            .as_ref()
            .ok_or_else(|| format!("this device has no key for epoch {}", info.epoch))?;
        let key = wrapping.unwrap(sealed, info.epoch)?;
        let wrap = wrapping.wrap_for(recipient_public_hex, info.epoch, key.as_bytes())?;
        wraps.push((info.epoch.to_string(), wrap));
    }
    Ok(wraps)
}

/// Builds a keyring from the epochs the server returned, verifying
/// every publication against the pinned member set first (docs 4.9).
/// The canonical chain is walked from the initial epoch following
/// parent links; forks resolve to the lowest child id, as the server
/// does. Epochs without a wrap for this device are skipped; a wrapped
/// key that does not open is an envelope error, never ignored.
#[allow(clippy::too_many_arguments)]
pub fn keyring_from_epochs(
    wrapping: &WrappingKey,
    initial: VaultKey,
    epochs: &Epochs,
    trust: &PinnedTrust,
    vault: VaultId,
    _device: DeviceId,
) -> Result<KeyRing, SyncError> {
    trust.check_epoch_rollback(&epochs.epochs)?;
    let mut ring = KeyRing::single(initial);
    let mut current = None;
    let mut parent: Option<KeyEpoch> = None;
    let mut seen: std::collections::BTreeSet<KeyEpoch> = std::collections::BTreeSet::new();
    loop {
        // Next canonical epoch: lowest child of `parent` (None = the
        // initial epoch's first rotation, parented to None).
        let next = epochs
            .epochs
            .iter()
            .filter(|info| info.parent == parent && !seen.contains(&info.epoch))
            .min_by_key(|info| info.epoch);
        let Some(info) = next else { break };
        trust.verify_epoch_info(vault, info)?;
        seen.insert(info.epoch);
        parent = Some(info.epoch);
        let sealed = info.wrapped.clone().or_else(|| {
            info.wraps
                .iter()
                .find(|wrap| wrap.device == _device)
                .map(|wrap| wrap.sealed.clone())
        });
        let Some(sealed) = sealed else { continue };
        let key = wrapping
            .unwrap(&sealed, info.epoch)
            .map_err(|error| SyncError::Envelope(error.to_string()))?;
        ring.insert(info.epoch, key);
        current = Some(info.epoch);
    }
    if let Some(epoch) = current {
        ring.set_current(epoch)
            .map_err(|_| SyncError::Envelope("the current epoch has no key".into()))?;
    }
    Ok(ring)
}

/// Builds a keyring from the recovery-kit wraps. A kit holder can read
/// every canonical epoch listed; a missing recovery wrap stops with a
/// clear error rather than silently serving only the initial epoch.
/// The caller verifies publications against a root-seeded pin before
/// trusting the list (see `keyring_from_epochs`).
#[allow(clippy::too_many_arguments)]
pub fn keyring_from_recovery(
    kit: &pkm_mesh::RecoveryKit,
    initial: VaultKey,
    epochs: &Epochs,
    trust: &PinnedTrust,
    vault: VaultId,
) -> Result<KeyRing, SyncError> {
    for info in &epochs.epochs {
        trust.verify_epoch_info(vault, info)?;
    }
    let wrapping = WrappingKey::from_bytes(kit.recovery_wrapping_secret(""));
    let mut ring = KeyRing::single(initial);
    let mut current = None;
    for info in &epochs.epochs {
        let sealed = info.recovery.as_deref().ok_or_else(|| {
            SyncError::Envelope("the recovery kit has no wrap for a canonical epoch".into())
        })?;
        let key = wrapping
            .unwrap(sealed, info.epoch)
            .map_err(|error| SyncError::Envelope(error.to_string()))?;
        ring.insert(info.epoch, key);
        current = Some(info.epoch);
    }
    if let Some(epoch) = current {
        ring.set_current(epoch)
            .map_err(|_| SyncError::Envelope("the current epoch has no key".into()))?;
    }
    Ok(ring)
}

fn public_from_hex(text: &str) -> Result<PublicKey, String> {
    if text.len() != 64 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("invalid wrapping public key".into());
    }
    let mut bytes = [0u8; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16)
            .map_err(|_| "invalid wrapping public key".to_string())?;
    }
    Ok(PublicKey::from(bytes))
}

fn aad(epoch: KeyEpoch) -> Vec<u8> {
    let mut aad = WRAP_LABEL.to_vec();
    aad.extend_from_slice(epoch.as_bytes());
    aad
}

fn derive_key(
    shared: &[u8; 32],
    ephemeral_public: &[u8; 32],
    recipient_public: &[u8; 32],
    epoch: KeyEpoch,
) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(WRAP_LABEL);
    hash.update(shared);
    hash.update(ephemeral_public);
    hash.update(recipient_public);
    hash.update(epoch.as_bytes());
    hash.finalize().into()
}

#[cfg(test)]
mod tests {
    use super::{WrappingKey, ZEROIZED_DROPS};
    use std::sync::atomic::Ordering;
    use zeroize::Zeroize;

    #[test]
    fn wrapping_key_wipes_its_secret_on_drop() {
        // The wrapper owns plain bytes, so its `Drop` is the only place
        // that can erase them. The counter proves that drop runs; the
        // zeroize crate's `Zeroize` impl is what erases the bytes.
        assert!(std::mem::needs_drop::<WrappingKey>());
        let mut secret = [0x5Au8; 32];
        secret.zeroize();
        assert_eq!(secret, [0u8; 32]);
        let before = ZEROIZED_DROPS.load(Ordering::Relaxed);
        drop(WrappingKey::from_bytes([0x5A; 32]));
        assert_eq!(ZEROIZED_DROPS.load(Ordering::Relaxed), before + 1);
    }
}
