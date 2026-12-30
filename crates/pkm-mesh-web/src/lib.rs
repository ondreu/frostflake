//! The device mesh in a browser, built with wasm-bindgen: the same records,
//! sessions, pairing and merge as `pkm-mesh-native`, over iroh through a
//! relay. It runs in a worker (`apps/web/src/mesh-worker.ts`), which gives it
//! the vault and the device's private storage, and lets one tab at a time
//! run a vault's device.
//!
//! Errors that reach the page name no key, token, code or link.

// Only a browser runs the rest. The workspace still builds elsewhere without
// it, and tests this part there.
pub mod live;

#[cfg(target_arch = "wasm32")]
mod guest;
#[cfg(target_arch = "wasm32")]
mod guests;
#[cfg(target_arch = "wasm32")]
mod host;
#[cfg(target_arch = "wasm32")]
mod join;
#[cfg(target_arch = "wasm32")]
mod kit;
#[cfg(target_arch = "wasm32")]
mod meet;
#[cfg(target_arch = "wasm32")]
mod mesh;
#[cfg(target_arch = "wasm32")]
mod net;
#[cfg(target_arch = "wasm32")]
mod page;
#[cfg(target_arch = "wasm32")]
mod pair;

#[cfg(target_arch = "wasm32")]
pub use {
    guest::{Guest, GuestHost},
    host::{JoinStore, MeshHost},
    join::Join,
    kit::Kit,
    mesh::Mesh,
    page::*,
};
