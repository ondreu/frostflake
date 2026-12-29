//! Pairing a new device with a short code and approval on screen.
//!
//! The transport supplies [`Conn`]: whole messages in order and a binding
//! that both ends share. The PAKE itself is SPAKE2 with the code as the
//! password; the code never crosses the connection. The mesh and the sync
//! server use the same primitives, with the mesh keeping its wire format.
//!
//! The channel seals messages with HMAC tags. [`PairingSecrets`] adds an
//! encrypted envelope for the data a new server device needs after approval.

#[cfg(feature = "camera")]
pub mod camera;
pub mod code;
pub mod conn;
pub mod envelope;
pub mod keys;
pub mod pake;
#[cfg(feature = "qr")]
pub mod qr;

pub use code::{Code, CodeError, MAX_WRONG};
pub use conn::{AUTH_CAP, AsyncConn, Blocking, Conn, PRE_AUTH_CAP, ROSTER_CAP, at_once};
pub use envelope::{EnvelopeError, MAX_BOOTSTRAP, PairingSecrets, SessionGrant};
pub use keys::{
    derive_owner_signing_secret, derive_recovery_wrapping_secret, derive_server_content_key,
};
pub use pake::{
    AcceptedJoiner, JOINER, MAX_NAME, MEMBER, Pake, PakeError, PakeHost, PakeJoiner, SystemRng,
    WRONG_CODE, accept_joiner, acceptable, establish, new_code,
};
