//! A device's long-term Ed25519 signing key for the server key chain
//! (docs/crypto.md 4.9), plus the owner-key derivation seam used by
//! restores. The secret has no `Debug` or `Display`.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signer as _, SigningKey};
use pkm_sync::{
    DeviceId, KeyEpoch, VaultId,
    chain::{self, ChainChange, ChainOp, Checkpoint},
};

/// A device signing secret. Never printed, never sent anywhere.
#[derive(Clone)]
pub struct DeviceSigningKey {
    secret: [u8; 32],
}

impl DeviceSigningKey {
    pub fn generate() -> Result<Self, getrandom::Error> {
        let mut secret = [0u8; 32];
        getrandom::fill(&mut secret)?;
        Ok(Self { secret })
    }

    pub fn from_bytes(secret: [u8; 32]) -> Self {
        Self { secret }
    }

    pub fn to_hex(&self) -> String {
        chain::hex(&self.secret)
    }

    pub fn from_hex(text: &str) -> Option<Self> {
        Some(Self {
            secret: chain::decode_hex_32(text)?,
        })
    }

    /// The public key, 64 lowercase hex digits.
    pub fn public_hex(&self) -> String {
        chain::hex(&self.signing_key().verifying_key().to_bytes())
    }

    fn signing_key(&self) -> SigningKey {
        SigningKey::from_bytes(&self.secret)
    }

    fn sign_b64(&self, payload: &[u8]) -> String {
        STANDARD.encode(self.signing_key().sign(payload).to_bytes())
    }

    /// Signs a `Create` op admitting `device` as the first member.
    pub fn sign_create(
        &self,
        root_public: &str,
        device: DeviceId,
        signing_public: &str,
        wrapping_public: &str,
    ) -> ChainOp {
        let change = ChainChange::Create {
            root: root_public.to_owned(),
            device,
            signing: signing_public.to_owned(),
            wrapping: wrapping_public.to_owned(),
        };
        let payload = ChainOp::payload(&[], &change, &self.public_hex());
        ChainOp {
            parents: Vec::new(),
            change,
            signer: self.public_hex(),
            signature: self.sign_b64(&payload),
        }
    }

    /// Signs an `Add` op admitting a device, following `parents`.
    pub fn sign_add(
        &self,
        parents: Vec<String>,
        device: DeviceId,
        signing_public: &str,
        wrapping_public: &str,
    ) -> ChainOp {
        let change = ChainChange::Add {
            device,
            signing: signing_public.to_owned(),
            wrapping: wrapping_public.to_owned(),
        };
        let mut sorted = parents.clone();
        sorted.sort();
        sorted.dedup();
        let payload = ChainOp::payload(&sorted, &change, &self.public_hex());
        ChainOp {
            parents: sorted,
            change,
            signer: self.public_hex(),
            signature: self.sign_b64(&payload),
        }
    }

    /// Signs a `Remove` op ending a device's membership.
    pub fn sign_remove(&self, parents: Vec<String>, device: DeviceId) -> ChainOp {
        let change = ChainChange::Remove { device };
        let mut sorted = parents.clone();
        sorted.sort();
        sorted.dedup();
        let payload = ChainOp::payload(&sorted, &change, &self.public_hex());
        ChainOp {
            parents: sorted,
            change,
            signer: self.public_hex(),
            signature: self.sign_b64(&payload),
        }
    }

    /// Signs an epoch publication for this device.
    pub fn sign_epoch_publication(
        &self,
        vault: VaultId,
        epoch: KeyEpoch,
        parent: Option<KeyEpoch>,
        wraps_digest_hex: &str,
        publisher_public: &str,
    ) -> String {
        let payload =
            chain::epoch_payload(vault, epoch, parent, wraps_digest_hex, publisher_public);
        self.sign_b64(&payload)
    }

    /// Signs a monotonic history checkpoint (docs/crypto.md 4.10).
    pub fn sign_checkpoint(
        &self,
        vault: VaultId,
        sequence: u64,
        head_digest: &str,
        epoch: KeyEpoch,
    ) -> Checkpoint {
        let unsigned = Checkpoint {
            vault,
            sequence,
            head_digest: head_digest.to_owned(),
            epoch,
            signer: self.public_hex(),
            signature: String::new(),
        };
        let signature = self.sign_b64(&unsigned.payload());
        Checkpoint {
            signature,
            ..unsigned
        }
    }

    /// Signs a wrapping-key registration for this device.
    pub fn sign_wrapping_registration(
        &self,
        vault: VaultId,
        device: DeviceId,
        wrapping_public: &str,
    ) -> String {
        let payload = chain::wrapping_payload(vault, device, wrapping_public);
        self.sign_b64(&payload)
    }
}

impl DeviceSigningKey {
    /// `Create` with this key as both root and signer.
    pub fn create(
        root: &DeviceSigningKey,
        device: DeviceId,
        signing_public: String,
        wrapping_public: String,
    ) -> ChainOp {
        root.sign_create(
            &root.public_hex(),
            device,
            &signing_public,
            &wrapping_public,
        )
    }

    pub fn add(
        signer: &DeviceSigningKey,
        parents: Vec<[u8; 32]>,
        device: DeviceId,
        signing_public: String,
        wrapping_public: String,
    ) -> ChainOp {
        signer.sign_add(
            parents.iter().map(|bytes| chain::hex(bytes)).collect(),
            device,
            &signing_public,
            &wrapping_public,
        )
    }

    pub fn remove(signer: &DeviceSigningKey, parents: Vec<[u8; 32]>, device: DeviceId) -> ChainOp {
        signer.sign_remove(
            parents.iter().map(|bytes| chain::hex(bytes)).collect(),
            device,
        )
    }
}
