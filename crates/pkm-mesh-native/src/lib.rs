//! The serverless mesh (`pkm-mesh`) on a vault folder: the shared core's
//! revision-checked sync writes, so the mesh writes notes the same way the
//! app, MCP, and the server path do.

pub mod config;
pub mod contacts;
pub mod discovery;
pub mod guests;
pub mod internet;
pub mod mailbox;
pub mod map;
mod meet;
mod members;
pub mod noise;
pub mod pair;
pub mod relay;
pub mod running;
pub mod service;
pub mod setup;
pub mod state;
mod tries;

use std::sync::{Mutex, MutexGuard};

use pkm_core::Revision;
use pkm_mesh::disk::{Disk, View};
use pkm_vault_fs::{Vault, VaultError};

/// Conflict copies are found by name in the vault, the same for server
/// sync and the mesh; see [`Vault::conflict_copies`].
pub use pkm_vault_fs::ConflictCopy;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The conflict copies among the files `vault` may read, sorted by path:
/// those of server sync and of the mesh alike.
pub fn conflict_copies(vault: &Vault) -> Result<Vec<ConflictCopy>, VaultError> {
    vault.conflict_copies()
}

/// A vault folder as the mesh sees it.
pub struct VaultDisk<'a>(pub &'a Vault);

fn revision(text: &str) -> Result<Revision, VaultError> {
    text.parse().map_err(|_| VaultError::InvalidNotePath)
}

impl Disk for VaultDisk<'_> {
    type Error = VaultError;

    fn list(&self) -> Result<Vec<(String, String)>, VaultError> {
        Ok(self
            .0
            .sync_list()?
            .into_iter()
            .map(|(path, revision)| (path, revision.to_string()))
            .collect())
    }

    fn read(&self, path: &str) -> Result<Vec<u8>, VaultError> {
        self.0.sync_read(path)
    }

    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), VaultError> {
        self.0
            .sync_write(path, bytes, expected.map(revision).transpose()?)
    }

    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), VaultError> {
        self.0.sync_rename(from, to, revision(expected)?)
    }

    fn delete(&self, path: &str, expected: &str) -> Result<(), VaultError> {
        self.0.sync_delete(path, revision(expected)?)
    }

    fn revision(&self, bytes: &[u8]) -> String {
        Revision::of(bytes).to_string()
    }

    fn kept_apart<'a>(&self, paths: &[&'a str]) -> Vec<&'a str> {
        self.0.sync_kept_apart(paths)
    }

    fn kept_apart_of(&self, view: &View) -> Vec<String> {
        self.0.sync_kept_apart_of(view)
    }

    fn hides_any(&self) -> bool {
        self.0.sync_hides_any()
    }

    fn hidden(&self, view: &View) -> Vec<String> {
        self.0.sync_hidden(view)
    }

    fn hide(&self, path: &str, expected: &str) -> Result<(), VaultError> {
        self.0.sync_hide(path, revision(expected)?)
    }
}
