//! Encryption of blobs and metadata records: XChaCha20-Poly1305 with a
//! random nonce, associated data that binds each object to its vault, file,
//! version, and position, and padding to size buckets.
//!
//! A sealed object is `nonce (24) || ciphertext`, where the plaintext is
//! `length (8, little endian) || data || zeros`, and the whole object is
//! exactly one bucket long: a multiple of 4 KiB up to 64 KiB, then a power
//! of two, at most [`MAX_BLOB`].

use std::collections::BTreeMap;

use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};

use crate::ids::{FileId, KeyEpoch, VaultId, VersionId};

/// The largest sealed object, and so the largest blob the server accepts.
pub const MAX_BLOB: usize = 4 << 20;
const NONCE: usize = 24;
const TAG: usize = 16;
const LENGTH: usize = 8;
/// Bytes a sealed object adds to its data before padding.
pub const OVERHEAD: usize = NONCE + TAG + LENGTH;
/// The most data one sealed object holds; larger files are split into
/// chunks of this size.
pub const CHUNK_SIZE: usize = MAX_BLOB - OVERHEAD;
const SMALL_STEP: usize = 4 << 10;
const SMALL_LIMIT: usize = 64 << 10;

/// The sealed size for `data_len` bytes of data.
pub fn sealed_len(data_len: usize) -> usize {
    let needed = data_len + OVERHEAD;
    if needed <= SMALL_LIMIT {
        needed.div_ceil(SMALL_STEP) * SMALL_STEP
    } else {
        needed.next_power_of_two()
    }
}

/// The vault key. It never leaves the devices.
#[derive(Clone)]
pub struct VaultKey([u8; 32]);

impl VaultKey {
    pub fn generate() -> Result<Self, getrandom::Error> {
        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes)?;
        Ok(Self(bytes))
    }

    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    fn cipher(&self) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new((&self.0).into())
    }
}

impl std::fmt::Debug for VaultKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("VaultKey(..)")
    }
}

impl Drop for VaultKey {
    fn drop(&mut self) {
        // Best effort: the optimizer may keep copies elsewhere.
        self.0.fill(0);
    }
}

/// The epoch keys a device holds. New writes use [`KeyRing::current`];
/// reads select the key named by a version or source.
#[derive(Clone, Debug)]
pub struct KeyRing {
    current: KeyEpoch,
    keys: BTreeMap<KeyEpoch, VaultKey>,
}

impl KeyRing {
    /// A ring for a pre-rotation device: one legacy key.
    pub fn single(key: VaultKey) -> Self {
        let mut keys = BTreeMap::new();
        keys.insert(KeyEpoch::INITIAL, key);
        Self {
            current: KeyEpoch::INITIAL,
            keys,
        }
    }

    /// A ring whose current epoch is `epoch`; `key` must belong there.
    pub fn with_current(epoch: KeyEpoch, key: VaultKey) -> Self {
        let mut keys = BTreeMap::new();
        keys.insert(epoch, key);
        Self {
            current: epoch,
            keys,
        }
    }

    /// Adds an old or current key. The current epoch is unchanged.
    pub fn insert(&mut self, epoch: KeyEpoch, key: VaultKey) -> Option<VaultKey> {
        self.keys.insert(epoch, key)
    }

    pub fn set_current(&mut self, epoch: KeyEpoch) -> Result<(), EnvelopeError> {
        if self.keys.contains_key(&epoch) {
            self.current = epoch;
            Ok(())
        } else {
            Err(EnvelopeError::Invalid)
        }
    }

    pub fn current_epoch(&self) -> KeyEpoch {
        self.current
    }

    pub fn current(&self) -> &VaultKey {
        self.keys
            .get(&self.current)
            .expect("the current epoch is always in the ring")
    }

    pub fn get(&self, epoch: KeyEpoch) -> Option<&VaultKey> {
        self.keys.get(&epoch)
    }

    pub fn key(&self, epoch: KeyEpoch) -> Result<&VaultKey, EnvelopeError> {
        self.get(epoch).ok_or(EnvelopeError::Invalid)
    }

    /// Every key in the ring (a restore persisting the epoch keys it
    /// unwrapped from the recovery wraps uses this).
    pub fn keys(&self) -> &BTreeMap<KeyEpoch, VaultKey> {
        &self.keys
    }
}

/// What an object is and where it belongs. Decryption fails unless the
/// binding matches the one used to seal it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Binding {
    pub vault: VaultId,
    pub file: FileId,
    pub version: VersionId,
    pub epoch: KeyEpoch,
    pub part: Part,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    /// The metadata record of a version with this content mode.
    Metadata { mode: u8 },
    /// The chunk at this index of a version's content.
    Chunk { index: u32 },
}

impl Binding {
    pub fn associated_data_for_test(&self) -> Vec<u8> {
        self.associated_data()
    }

    fn associated_data(&self) -> Vec<u8> {
        let mut data = Vec::with_capacity(64);
        data.extend_from_slice(b"pkm-sync/v2\0");
        data.extend_from_slice(self.epoch.as_bytes());
        data.extend_from_slice(self.vault.as_bytes());
        data.extend_from_slice(self.file.as_bytes());
        data.extend_from_slice(self.version.as_bytes());
        match self.part {
            Part::Metadata { mode } => data.extend_from_slice(&[0, mode]),
            Part::Chunk { index } => {
                data.push(1);
                data.extend_from_slice(&index.to_be_bytes());
            }
        }
        data
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvelopeError {
    /// More than [`CHUNK_SIZE`] bytes of data.
    TooLarge,
    /// No random nonce was available.
    Random,
    /// Wrong key, wrong binding, tampered, truncated, or not canonical.
    Invalid,
}

impl std::fmt::Display for EnvelopeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::TooLarge => "data too large for one sealed object",
            Self::Random => "no random nonce available",
            Self::Invalid => "sealed object is invalid or does not belong here",
        })
    }
}

impl std::error::Error for EnvelopeError {}

/// Seals with a fixed nonce, for known-answer tests. Production `seal`
/// draws the nonce from the OS RNG; this seam pins the exact bytes.
pub fn seal_with_nonce_for_test(
    key: &VaultKey,
    binding: &Binding,
    data: &[u8],
    nonce: [u8; 24],
) -> Result<Vec<u8>, EnvelopeError> {
    if data.len() > CHUNK_SIZE {
        return Err(EnvelopeError::TooLarge);
    }
    let total = sealed_len(data.len());
    let mut padded = Vec::with_capacity(total - NONCE - TAG);
    padded.extend_from_slice(&(data.len() as u64).to_le_bytes());
    padded.extend_from_slice(data);
    padded.resize(total - NONCE - TAG, 0);
    let associated = binding.associated_data();
    let ciphertext = key
        .cipher()
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: &padded,
                aad: &associated,
            },
        )
        .map_err(|_| EnvelopeError::Invalid)?;
    let mut sealed = Vec::with_capacity(total);
    sealed.extend_from_slice(&nonce);
    sealed.extend_from_slice(&ciphertext);
    debug_assert_eq!(sealed.len(), total);
    Ok(sealed)
}

pub fn seal(key: &VaultKey, binding: &Binding, data: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
    if data.len() > CHUNK_SIZE {
        return Err(EnvelopeError::TooLarge);
    }
    let total = sealed_len(data.len());
    let mut padded = Vec::with_capacity(total - NONCE - TAG);
    padded.extend_from_slice(&(data.len() as u64).to_le_bytes());
    padded.extend_from_slice(data);
    padded.resize(total - NONCE - TAG, 0);
    let mut nonce = [0; NONCE];
    getrandom::fill(&mut nonce).map_err(|_| EnvelopeError::Random)?;
    let associated = binding.associated_data();
    let ciphertext = key
        .cipher()
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: &padded,
                aad: &associated,
            },
        )
        .map_err(|_| EnvelopeError::Invalid)?;
    let mut sealed = Vec::with_capacity(total);
    sealed.extend_from_slice(&nonce);
    sealed.extend_from_slice(&ciphertext);
    debug_assert_eq!(sealed.len(), total);
    Ok(sealed)
}

pub fn open(key: &VaultKey, binding: &Binding, sealed: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
    if sealed.len() < OVERHEAD || sealed.len() > MAX_BLOB {
        return Err(EnvelopeError::Invalid);
    }
    let (nonce, ciphertext) = sealed.split_at(NONCE);
    let associated = binding.associated_data();
    let padded = key
        .cipher()
        .decrypt(
            XNonce::from_slice(nonce),
            Payload {
                msg: ciphertext,
                aad: &associated,
            },
        )
        .map_err(|_| EnvelopeError::Invalid)?;
    let (length, rest) = padded.split_at(LENGTH);
    let length = u64::from_le_bytes(length.try_into().expect("eight bytes"));
    let length = usize::try_from(length).map_err(|_| EnvelopeError::Invalid)?;
    // Canonical padding only: the right bucket and zeros after the data.
    if length > rest.len()
        || sealed_len(length) != sealed.len()
        || rest[length..].iter().any(|&byte| byte != 0)
    {
        return Err(EnvelopeError::Invalid);
    }
    Ok(rest[..length].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::{FileId, KeyEpoch, VaultId, VersionId};

    fn binding(part: Part) -> Binding {
        Binding {
            vault: VaultId::from_bytes([1; 16]),
            file: FileId::from_bytes([2; 16]),
            version: VersionId::from_bytes([3; 16]),
            epoch: KeyEpoch::INITIAL,
            part,
        }
    }

    #[test]
    fn buckets_sizes() {
        for (data, expected) in [
            (0, 4096),
            (1, 4096),
            (4096 - OVERHEAD, 4096),
            (4097 - OVERHEAD, 8192),
            (4095, 8192),
            (4096, 8192),
            (4097, 8192),
            (65536 - OVERHEAD, 65536),
            (65537 - OVERHEAD, 131072),
            (CHUNK_SIZE, MAX_BLOB),
        ] {
            assert_eq!(sealed_len(data), expected, "{data}");
        }
    }

    #[test]
    fn round_trips_every_bucket_edge() {
        let key = VaultKey::generate().unwrap();
        let chunk = binding(Part::Chunk { index: 0 });
        for size in [0, 1, 4095, 4096, 4097, 70_000, CHUNK_SIZE] {
            let data: Vec<u8> = (0..size).map(|index| (index * 7 % 251) as u8).collect();
            let sealed = seal(&key, &chunk, &data).unwrap();
            assert_eq!(sealed.len(), sealed_len(size));
            assert_eq!(open(&key, &chunk, &sealed).unwrap(), data, "{size}");
        }
        assert_eq!(
            seal(&key, &chunk, &vec![0; CHUNK_SIZE + 1]),
            Err(EnvelopeError::TooLarge)
        );
        // A fresh nonce each time: equal data does not give equal blobs.
        assert_ne!(
            seal(&key, &chunk, b"same").unwrap(),
            seal(&key, &chunk, b"same").unwrap()
        );
    }

    #[test]
    fn refuses_other_keys_bindings_and_tampering() {
        let key = VaultKey::generate().unwrap();
        let chunk = binding(Part::Chunk { index: 0 });
        let sealed = seal(&key, &chunk, "# Résumé\r\n".as_bytes()).unwrap();
        let other_key = VaultKey::generate().unwrap();
        assert_eq!(
            open(&other_key, &chunk, &sealed),
            Err(EnvelopeError::Invalid)
        );
        let moved = [
            Binding {
                vault: VaultId::from_bytes([9; 16]),
                ..chunk
            },
            Binding {
                file: FileId::from_bytes([9; 16]),
                ..chunk
            },
            Binding {
                version: VersionId::from_bytes([9; 16]),
                ..chunk
            },
            Binding {
                epoch: KeyEpoch::from_bytes([9; 16]),
                ..chunk
            },
            binding(Part::Chunk { index: 1 }),
            binding(Part::Metadata { mode: 0 }),
        ];
        for binding in moved {
            assert_eq!(open(&key, &binding, &sealed), Err(EnvelopeError::Invalid));
        }
        let metadata = seal(&key, &binding(Part::Metadata { mode: 1 }), b"{}").unwrap();
        assert_eq!(
            open(&key, &binding(Part::Metadata { mode: 2 }), &metadata),
            Err(EnvelopeError::Invalid)
        );
        for index in [0, NONCE, sealed.len() - 1] {
            let mut tampered = sealed.clone();
            tampered[index] ^= 1;
            assert_eq!(open(&key, &chunk, &tampered), Err(EnvelopeError::Invalid));
        }
        assert_eq!(
            open(&key, &chunk, &sealed[..sealed.len() - 1]),
            Err(EnvelopeError::Invalid)
        );
        assert_eq!(open(&key, &chunk, &[]), Err(EnvelopeError::Invalid));
    }

    #[test]
    fn refuses_non_canonical_padding() {
        let key = VaultKey::generate().unwrap();
        let chunk = binding(Part::Chunk { index: 0 });
        let associated = chunk.associated_data();
        let forge = |padded: Vec<u8>| {
            let nonce = [7; NONCE];
            let mut sealed = nonce.to_vec();
            sealed.extend(
                key.cipher()
                    .encrypt(
                        XNonce::from_slice(&nonce),
                        Payload {
                            msg: &padded,
                            aad: &associated,
                        },
                    )
                    .unwrap(),
            );
            open(&key, &chunk, &sealed)
        };
        let body = 4096 - NONCE - TAG;
        let mut padded = vec![0; body];
        padded[..LENGTH].copy_from_slice(&3u64.to_le_bytes());
        padded[LENGTH..LENGTH + 3].copy_from_slice(b"abc");
        assert_eq!(forge(padded.clone()).unwrap(), b"abc");
        // A non-zero byte in the padding.
        let mut dirty = padded.clone();
        dirty[body - 1] = 1;
        assert_eq!(forge(dirty), Err(EnvelopeError::Invalid));
        // A length beyond the data.
        let mut long = padded.clone();
        long[..LENGTH].copy_from_slice(&(body as u64).to_le_bytes());
        assert_eq!(forge(long), Err(EnvelopeError::Invalid));
        // Three bytes padded to a larger bucket than needed.
        let mut oversized = vec![0; 8192 - NONCE - TAG];
        oversized[..LENGTH + 3].copy_from_slice(&padded[..LENGTH + 3]);
        assert_eq!(forge(oversized), Err(EnvelopeError::Invalid));
    }
}
