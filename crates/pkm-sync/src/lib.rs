//! Sync protocol and client building blocks; see `docs/sync.md`.
//!
//! This crate holds what every endpoint shares: identifiers, the encryption
//! envelope with padding, and the messages exchanged with the sync server.
//! The server and the client loop build on it.

pub mod api;
pub mod chain;
pub mod engine;
pub mod envelope;
pub mod excludes;
pub mod ids;
pub mod naming;
pub mod protocol;

pub use api::ChainResponse;
pub use chain::{ChainChange, ChainOp, Checkpoint, HistoryListing};
pub use envelope::{EnvelopeError, KeyRing, VaultKey};
pub use ids::{BlobId, DeviceId, FileId, GroupId, InvalidId, KeyEpoch, VaultId, VersionId};
pub use protocol::{
    Changes, ConflictPublish, ConflictRecord, ConflictResolve, Conflicts, Content, DeviceWrapping,
    EpochInfo, EpochPublish, EpochPublishResult, Epochs, FileVersions, GcReport, Heads, Metadata,
    Push, PushResult, Sequenced, Source, Version, WrappedKey, WrappingKeys,
};
