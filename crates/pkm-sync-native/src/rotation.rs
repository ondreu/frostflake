//! The server-path rotation job for a native device. The job itself is in
//! `pkm-sync-keys` and shared with the browser; this module keeps the
//! checkpoint in the device's private state folder.

use pkm_sync::engine::SyncError;

pub use pkm_sync_keys::rotation::{
    CheckpointStore, MemoryCheckpoint, RotationCheckpoint, RotationReport, checkpoint_pending,
    rotate, rotate_fresh,
};

use crate::FileStateStore;

impl CheckpointStore for FileStateStore {
    async fn load_checkpoint(&self) -> Result<Option<Vec<u8>>, SyncError> {
        self.load_rotation()
    }

    async fn save_checkpoint(&self, bytes: &[u8]) -> Result<(), SyncError> {
        self.save_rotation(bytes)
    }
}
