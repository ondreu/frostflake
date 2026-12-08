//! The device's long-term X25519 key for wrapping epoch keys.

use getrandom::Error;
use x25519_dalek::{PublicKey, StaticSecret};

/// A device wrapping secret. It has no `Debug` or `Display`, so it cannot be
/// printed by accident.
#[derive(Clone)]
pub struct WrappingKey {
    secret: [u8; 32],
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
}
