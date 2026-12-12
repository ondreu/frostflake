//! The encrypted envelope a member sends to a new server device after it
//! approves the pairing. The server relays it but cannot open it.

use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::pake::Pake;

const NONCE: usize = 24;
const KEY_LABEL: &[u8] = b"pkm-pairing envelope key 1";
const AAD_LABEL: &[u8] = b"pkm-pairing secrets 1\0";

/// What a new server device needs after approval. It deliberately has no
/// Debug or Display: it holds the content key and the device token.
#[derive(Serialize, Deserialize)]
pub struct PairingSecrets {
    pub vault_id: String,
    pub server_content_key: [u8; 32],
    pub device_token: String,
    /// Present when the member approved a web session (web server mode).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<SessionGrant>,
    /// The vault owner (root) signing public key, so the joiner can pin
    /// the key-chain genesis out-of-band (docs/crypto.md 4.9).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_signing_public: Option<String>,
}

/// What a web session learns about itself at approval. The lease is the
/// server's; the bootstrap is the member's vault profile and appearance
/// settings, so the session needs nothing from browser storage.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionGrant {
    pub device_id: String,
    /// Unix seconds, as the server set it.
    pub expires_at: u64,
    pub read_only: bool,
    /// Opaque JSON, at most [`MAX_BOOTSTRAP`] bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bootstrap: Option<String>,
}

/// The largest session bootstrap: the whole envelope must fit one pairing
/// mailbox message (8 KiB on the server).
pub const MAX_BOOTSTRAP: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvelopeError {
    /// No random nonce was available.
    Random,
    /// The envelope is truncated, tampered with, or for another channel.
    Invalid,
}

impl std::fmt::Display for EnvelopeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Random => "no random nonce available",
            Self::Invalid => "pairing envelope is invalid",
        })
    }
}

impl std::error::Error for EnvelopeError {}

fn key(pake: &Pake) -> [u8; 32] {
    let mut mac =
        <Hmac<Sha256> as Mac>::new_from_slice(pake.shared()).expect("HMAC takes any key length");
    mac.update(KEY_LABEL);
    mac.finalize().into_bytes().into()
}

fn associated(pake: &Pake) -> Vec<u8> {
    let mut data = AAD_LABEL.to_vec();
    data.extend_from_slice(&pake.binding());
    data
}

pub(crate) fn seal(pake: &Pake, secrets: &PairingSecrets) -> Result<Vec<u8>, EnvelopeError> {
    let plain = serde_json::to_vec(secrets).map_err(|_| EnvelopeError::Invalid)?;
    let mut nonce = [0u8; NONCE];
    getrandom::fill(&mut nonce).map_err(|_| EnvelopeError::Random)?;
    let cipher = XChaCha20Poly1305::new((&key(pake)).into());
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: &plain,
                aad: &associated(pake),
            },
        )
        .map_err(|_| EnvelopeError::Invalid)?;
    let mut sealed = Vec::with_capacity(NONCE + ciphertext.len());
    sealed.extend_from_slice(&nonce);
    sealed.extend_from_slice(&ciphertext);
    Ok(sealed)
}

pub(crate) fn open(pake: &Pake, sealed: &[u8]) -> Result<PairingSecrets, EnvelopeError> {
    if sealed.len() <= NONCE {
        return Err(EnvelopeError::Invalid);
    }
    let (nonce, ciphertext) = sealed.split_at(NONCE);
    let cipher = XChaCha20Poly1305::new((&key(pake)).into());
    let plain = cipher
        .decrypt(
            XNonce::from_slice(nonce),
            Payload {
                msg: ciphertext,
                aad: &associated(pake),
            },
        )
        .map_err(|_| EnvelopeError::Invalid)?;
    serde_json::from_slice(&plain).map_err(|_| EnvelopeError::Invalid)
}
