//! The sync server: stores encrypted versions and blobs, applies pushes
//! with compare-and-swap, and serves the change feed; see `docs/sync.md`.

pub mod api;
pub mod mailbox;
pub mod store;
