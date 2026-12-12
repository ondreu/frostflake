//! Key rotation and key wrapping shared by the native and browser sync
//! clients. Nothing here touches the file system, the clock, or a network
//! library: the caller supplies the transport, the checkpoint storage, and
//! the time, so the same code compiles for `wasm32-unknown-unknown`.

pub mod chain_trust;
pub mod due;
pub mod history_guard;
pub mod rotation;
pub mod signing;
pub mod wrapping;
