//! The serverless mesh (`pkm-mesh`) on a vault folder: the shared core's
//! revision-checked sync writes, so the mesh writes notes the same way the
//! app, MCP, and the server path do.

pub mod contacts;
pub mod discovery;
pub mod noise;
pub mod running;
pub mod service;
pub mod state;

use pkm_core::Revision;
use pkm_mesh::disk::Disk;
use pkm_vault_fs::{Vault, VaultError};

/// A conflict copy the mesh made, found by its name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConflictCopy {
    /// The copy, which holds the version that lost the race.
    pub copy: String,
    /// The note it belongs to.
    pub note: String,
    /// Whether the note still exists (it may have been renamed or deleted).
    pub note_exists: bool,
}

/// The mesh's conflict copies among the files `vault` may read, sorted by
/// path. Reads only the folder, so it never waits for a session.
pub fn conflict_copies(vault: &Vault) -> Result<Vec<ConflictCopy>, VaultError> {
    let files = vault.sync_list()?;
    let paths: std::collections::BTreeSet<&str> =
        files.iter().map(|(path, _)| path.as_str()).collect();
    Ok(files
        .iter()
        .filter_map(|(path, _)| {
            let note = pkm_mesh::copy_origin(path)?;
            Some(ConflictCopy {
                copy: path.clone(),
                note_exists: paths.contains(note.as_str()),
                note,
            })
        })
        .collect())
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
}
