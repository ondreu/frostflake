//! Native implementations of the sync engine's traits: an HTTP transport,
//! a file-backed state store outside the vault, and a replica over the
//! shared core's [`Vault`], so sync writes go through the same scopes,
//! audit, and durable writes as every other write.

use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

use pkm_core::Revision;
use pkm_sync::{
    BlobId, Changes, Heads, Push, PushResult, VaultId, VersionId,
    engine::{Replica, StateStore, SyncError, SyncState, Transport},
};
use pkm_vault_fs::{Vault, VaultError};

pub mod config;
pub mod service;

pub use config::SyncConfig;
pub use service::{SyncService, SyncStatus};

/// A conflict copy that sync made, found by its name.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ConflictCopy {
    /// The copy, which holds the version that lost the race.
    pub copy: String,
    /// The note it belongs to.
    pub note: String,
    /// Whether the note still exists (it may have been renamed or deleted).
    pub note_exists: bool,
}

/// The conflict copies among the files `vault` may read, sorted by path.
pub fn conflict_copies(vault: &Vault) -> Result<Vec<ConflictCopy>, VaultError> {
    let files = vault.sync_list()?;
    let paths: std::collections::BTreeSet<&str> =
        files.iter().map(|(path, _)| path.as_str()).collect();
    let mut copies: Vec<ConflictCopy> = files
        .iter()
        .filter_map(|(path, _)| {
            let note = pkm_sync::naming::conflict_origin(path)?;
            Some(ConflictCopy {
                copy: path.clone(),
                note_exists: paths.contains(note.as_str()),
                note,
            })
        })
        .collect();
    copies.sort_by(|a, b| a.copy.cmp(&b.copy));
    Ok(copies)
}

// ----- Transport -----

/// The sync server over HTTP(S). Blocking: run it on a sync thread.
pub struct HttpTransport {
    agent: ureq::Agent,
    base: String,
    authorization: String,
}

impl HttpTransport {
    /// `server` is the base URL, such as `https://sync.example.internal`.
    /// HTTPS trusts the public web roots.
    pub fn new(server: &str, vault: VaultId, token: &str) -> Self {
        Self::with_roots(server, vault, token, None)
    }

    /// Like [`HttpTransport::new`], but HTTPS trusts only the certificate
    /// authorities in `ca_pem` (PEM), such as a self-hosted server's private
    /// CA, when given.
    pub fn with_ca(
        server: &str,
        vault: VaultId,
        token: &str,
        ca_pem: Option<&[u8]>,
    ) -> Result<Self, String> {
        let roots = ca_pem.map(parse_ca).transpose()?;
        Ok(Self::with_roots(server, vault, token, roots))
    }

    fn with_roots(
        server: &str,
        vault: VaultId,
        token: &str,
        roots: Option<Vec<ureq::tls::Certificate<'static>>>,
    ) -> Self {
        let mut config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(60)));
        if let Some(roots) = roots {
            config = config.tls_config(
                ureq::tls::TlsConfig::builder()
                    .root_certs(ureq::tls::RootCerts::Specific(std::sync::Arc::new(roots)))
                    .build(),
            );
        }
        let agent = config.build().new_agent();
        Self {
            agent,
            base: format!("{}/v1/vaults/{vault}", server.trim_end_matches('/')),
            authorization: format!("Bearer {token}"),
        }
    }

    fn failed(error: impl std::fmt::Display) -> SyncError {
        SyncError::Transport(error.to_string())
    }

    fn read(mut response: ureq::http::Response<ureq::Body>) -> Result<Vec<u8>, SyncError> {
        let status = response.status();
        let body = response
            .body_mut()
            .with_config()
            .limit(8 << 20)
            .read_to_vec()
            .map_err(Self::failed)?;
        if !status.is_success() {
            let code = serde_json::from_slice::<serde_json::Value>(&body)
                .ok()
                .and_then(|value| value["error"].as_str().map(str::to_owned))
                .unwrap_or_default();
            return Err(SyncError::Transport(format!("HTTP {status} {code}")));
        }
        Ok(body)
    }

    fn get(&self, path: &str) -> Result<Vec<u8>, SyncError> {
        let response = self
            .agent
            .get(format!("{}{path}", self.base))
            .header("Authorization", &self.authorization)
            .call()
            .map_err(Self::failed)?;
        Self::read(response)
    }

    fn post<T: serde::Serialize>(&self, path: &str, body: &T) -> Result<Vec<u8>, SyncError> {
        let response = self
            .agent
            .post(format!("{}{path}", self.base))
            .header("Authorization", &self.authorization)
            .header("Content-Type", "application/json")
            .send(&serde_json::to_vec(body).map_err(Self::failed)?[..])
            .map_err(Self::failed)?;
        Self::read(response)
    }

    /// Waits up to `seconds` (the server caps it at 25) for versions after
    /// `after`, and tells whether there are any, or the server's history
    /// was rewound. A cheap way to learn when to sync.
    pub fn wait_for_changes(&self, after: u64, seconds: u64) -> Result<bool, SyncError> {
        let page: serde_json::Value =
            Self::json(&self.get(&format!("/changes?after={after}&limit=1&wait={seconds}"))?)?;
        Ok(page["rewound"].as_bool() == Some(true)
            || page["versions"]
                .as_array()
                .is_some_and(|versions| !versions.is_empty()))
    }

    fn json<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, SyncError> {
        serde_json::from_slice(bytes).map_err(Self::failed)
    }
}

/// The certificates in a PEM file; at least one is required.
pub fn parse_ca(pem: &[u8]) -> Result<Vec<ureq::tls::Certificate<'static>>, String> {
    let mut certificates = Vec::new();
    for item in ureq::tls::parse_pem(pem) {
        if let ureq::tls::PemItem::Certificate(certificate) =
            item.map_err(|error| format!("invalid PEM: {error}"))?
        {
            certificates.push(certificate);
        }
    }
    if certificates.is_empty() {
        return Err("the CA file holds no certificate".into());
    }
    Ok(certificates)
}

impl Transport for HttpTransport {
    async fn heads(&self) -> Result<Heads, SyncError> {
        Self::json(&self.get("/heads")?)
    }

    async fn changes(
        &self,
        after: u64,
        checkpoint: Option<(u64, VersionId)>,
    ) -> Result<Changes, SyncError> {
        let at = checkpoint
            .map(|(seq, version)| format!("&at_seq={seq}&at={version}"))
            .unwrap_or_default();
        Self::json(&self.get(&format!("/changes?after={after}{at}&limit=200"))?)
    }

    async fn missing_blobs(&self, blobs: &[BlobId]) -> Result<Vec<BlobId>, SyncError> {
        if blobs.is_empty() {
            return Ok(Vec::new());
        }
        let value: serde_json::Value =
            Self::json(&self.post("/blobs/missing", &serde_json::json!({ "blobs": blobs }))?)?;
        serde_json::from_value(value["missing"].clone()).map_err(Self::failed)
    }

    async fn put_blob(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError> {
        let response = self
            .agent
            .put(format!("{}/blobs/{blob}", self.base))
            .header("Authorization", &self.authorization)
            .header("Content-Type", "application/octet-stream")
            .send(bytes)
            .map_err(Self::failed)?;
        Self::read(response).map(|_| ())
    }

    async fn get_blob(&self, blob: BlobId) -> Result<Vec<u8>, SyncError> {
        self.get(&format!("/blobs/{blob}"))
    }

    async fn push(&self, push: &Push) -> Result<PushResult, SyncError> {
        Self::json(&self.post("/versions", push)?)
    }
}

// ----- State store -----

/// Sync state in a private directory outside the vault: `state.json`,
/// merge bases under `bases/`, and the outbox under `outgoing/`. Every file
/// is written to a temporary name, synced, renamed, and the directory
/// synced.
pub struct FileStateStore {
    root: PathBuf,
    /// Held while this store is open with [`FileStateStore::open_owned`].
    _owner: Option<File>,
}

fn state_error(error: impl std::fmt::Display) -> SyncError {
    SyncError::State(error.to_string())
}

fn write_durably(directory: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    let mut suffix = [0u8; 8];
    getrandom::fill(&mut suffix).map_err(|error| io::Error::other(error.to_string()))?;
    let temporary = directory.join(format!(
        ".tmp-{}",
        suffix
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    ));
    let result = (|| {
        let mut file = File::create_new(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temporary, directory.join(name))?;
        #[cfg(unix)]
        File::open(directory)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn read_optional(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match File::open(path) {
        Ok(mut file) => {
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            Ok(Some(bytes))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn hex_name(name: &str) -> Result<&str, SyncError> {
    if name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(name)
    } else {
        Err(SyncError::State(format!("not a hash: {name}")))
    }
}

impl FileStateStore {
    /// Opens a private directory (mode 0700 on Unix), creating it.
    pub fn open(root: impl Into<PathBuf>) -> io::Result<Self> {
        let root = root.into();
        fs::create_dir_all(&root)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        }
        Ok(Self { root, _owner: None })
    }

    /// Opens the directory as the only owner of the replica: holds an
    /// exclusive lock on `owner.lock` until the store is dropped. A second
    /// owner, in this process or another, fails with `WouldBlock`.
    pub fn open_owned(root: impl Into<PathBuf>) -> io::Result<Self> {
        let mut store = Self::open(root)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(store.root.join("owner.lock"))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(fs::TryLockError::WouldBlock) => {
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    format!(
                        "{}: another process already syncs this replica",
                        store.root.display()
                    ),
                ));
            }
            Err(fs::TryLockError::Error(error)) => return Err(error),
        }
        store._owner = Some(lock);
        Ok(store)
    }
}

impl StateStore for FileStateStore {
    fn load(&self) -> Result<Option<SyncState>, SyncError> {
        read_optional(&self.root.join("state.json"))
            .map_err(state_error)?
            .map(|bytes| serde_json::from_slice(&bytes).map_err(state_error))
            .transpose()
    }

    fn save(&self, state: &SyncState) -> Result<(), SyncError> {
        let bytes = serde_json::to_vec(state).map_err(state_error)?;
        write_durably(&self.root, "state.json", &bytes).map_err(state_error)
    }

    fn save_base(&self, revision: &str, bytes: &[u8]) -> Result<(), SyncError> {
        let name = hex_name(revision)?;
        let directory = self.root.join("bases");
        if directory.join(name).exists() {
            return Ok(());
        }
        write_durably(&directory, name, bytes).map_err(state_error)
    }

    fn load_base(&self, revision: &str) -> Result<Option<Vec<u8>>, SyncError> {
        let name = hex_name(revision)?;
        read_optional(&self.root.join("bases").join(name)).map_err(state_error)
    }

    fn save_outgoing(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError> {
        write_durably(&self.root.join("outgoing"), &blob.to_string(), bytes).map_err(state_error)
    }

    fn load_outgoing(&self, blob: BlobId) -> Result<Vec<u8>, SyncError> {
        read_optional(&self.root.join("outgoing").join(blob.to_string()))
            .map_err(state_error)?
            .ok_or_else(|| SyncError::State(format!("outgoing blob {blob} is missing")))
    }

    fn clear_outgoing(&self) -> Result<(), SyncError> {
        match fs::remove_dir_all(self.root.join("outgoing")) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(state_error(error)),
        }
    }
}

// ----- Replica -----

/// The default size limit for synced files: 100 MiB.
pub const DEFAULT_MAX_FILE_BYTES: u64 = 100 << 20;

/// The vault, through the shared core.
pub struct VaultReplica<'a> {
    vault: &'a Vault,
    max_file_bytes: Option<u64>,
    /// Files over the limit at the last listing.
    oversized: std::sync::Mutex<Vec<String>>,
}

impl<'a> VaultReplica<'a> {
    /// A replica that leaves files larger than `max_file_bytes` on this
    /// device (`None`: no limit).
    pub fn new(vault: &'a Vault, max_file_bytes: Option<u64>) -> Self {
        Self {
            vault,
            max_file_bytes,
            oversized: std::sync::Mutex::new(Vec::new()),
        }
    }
}

fn vault_error(error: VaultError) -> SyncError {
    SyncError::Replica(format!("{} ({error})", error.code()))
}

fn revision(text: &str) -> Result<Revision, SyncError> {
    text.parse()
        .map_err(|_| SyncError::Replica("invalid revision".into()))
}

impl Replica for VaultReplica<'_> {
    fn list(&self) -> Result<Vec<(String, String)>, SyncError> {
        let listing = self
            .vault
            .sync_scan(self.max_file_bytes)
            .map_err(vault_error)?;
        *self
            .oversized
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = listing
            .oversized
            .into_iter()
            .map(|(path, _)| path)
            .collect();
        Ok(listing
            .files
            .into_iter()
            .map(|(path, revision)| (path, revision.to_string()))
            .collect())
    }

    fn oversized(&self) -> Result<Vec<String>, SyncError> {
        Ok(self
            .oversized
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone())
    }

    fn read(&self, path: &str) -> Result<Vec<u8>, SyncError> {
        self.vault.sync_read(path).map_err(vault_error)
    }

    fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), SyncError> {
        let expected = expected.map(revision).transpose()?;
        self.vault
            .sync_write(path, bytes, expected)
            .map_err(vault_error)
    }

    fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), SyncError> {
        self.vault
            .sync_rename(from, to, revision(expected)?)
            .map_err(vault_error)
    }

    fn delete(&self, path: &str, expected: &str) -> Result<(), SyncError> {
        self.vault
            .sync_delete(path, revision(expected)?)
            .map_err(vault_error)
    }
}
