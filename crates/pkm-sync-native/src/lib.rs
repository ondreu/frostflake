//! Native implementations of the sync engine's traits: an HTTP transport,
//! a file-backed state store outside the vault, and a replica over the
//! shared core's [`Vault`], so sync writes go through the same scopes,
//! audit, and durable writes as every other write.

use std::{
    cell::Cell,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

use pkm_core::Revision;
use pkm_sync::{
    BlobId, VaultId,
    api::{ApiTransport, Http},
    engine::{Replica, StateStore, SyncError, SyncState},
};
use pkm_vault_fs::{Vault, VaultError};

pub mod config;
pub mod rotation;
pub mod service;
pub mod setup;

/// The wrapping keys live in the shared `pkm-sync-keys` crate, so the
/// browser and the native clients share one copy of the code.
pub use pkm_sync_keys::wrapping;

pub use config::SyncConfig;
pub use pkm_sync_keys::chain_trust::PinnedTrust;
pub use pkm_sync_keys::history_guard::DeviceHistory;
pub use pkm_sync_keys::signing::DeviceSigningKey;
pub use service::{SyncService, SyncStatus};
pub use wrapping::WrappingKey;

/// Conflict copies are found by name in the vault, the same for server
/// sync and the mesh; see [`Vault::conflict_copies`].
pub use pkm_vault_fs::ConflictCopy;

/// The conflict copies among the files `vault` may read, sorted by path:
/// those of server sync and of the mesh alike.
pub fn conflict_copies(vault: &Vault) -> Result<Vec<ConflictCopy>, VaultError> {
    vault.conflict_copies()
}

// ----- Transport -----

/// Blocking HTTP(S) for [`ApiTransport`]: run it on a sync thread.
pub struct UreqHttp {
    agent: ureq::Agent,
    /// The `Retry-After` header (delta seconds, capped) of the latest answer.
    retry_after: Cell<Option<u64>>,
}

/// The sync server over HTTP(S). Blocking: run it on a sync thread.
pub type HttpTransport = ApiTransport<UreqHttp>;

impl UreqHttp {
    /// The latest `Retry-After` in seconds, when the server sent whole
    /// seconds (HTTP dates and invalid values are ignored). Capped at one
    /// hour so a bad header cannot stall sync indefinitely.
    pub fn retry_after(&self) -> Option<u64> {
        self.retry_after.get()
    }

    /// HTTPS trusts the public web roots; `roots` adds certificate
    /// authorities on top of them, such as a self-hosted server's private CA.
    pub fn new(roots: Option<Vec<ureq::tls::Certificate<'static>>>) -> Self {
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
        Self {
            agent: config.build().new_agent(),
            retry_after: Cell::new(None),
        }
    }
}

/// Sends one request and returns the status and the body of the answer.
pub type MailboxCourier =
    dyn Fn(pkm_mesh::mailbox::Request<'_>) -> Result<(u16, Vec<u8>), String> + Send + Sync;

/// Sends the requests of a mesh device to the user's own server used as a
/// mailbox (`pkm_mesh::mailbox`), with the same trust as sync with a server.
pub fn mailbox_courier(ca_pem: Option<&[u8]>) -> Result<std::sync::Arc<MailboxCourier>, String> {
    let http = std::sync::Mutex::new(UreqHttp::new(trusted_roots(ca_pem)?));
    Ok(std::sync::Arc::new(
        move |request: pkm_mesh::mailbox::Request<'_>| {
            // The agent alone: one slow request does not hold up another.
            let agent = http
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .agent
                .clone();
            let http = UreqHttp {
                agent,
                retry_after: Cell::new(None),
            };
            let login = request.token.map(|token| format!("Bearer {token}"));
            let mut headers = Vec::new();
            if let Some(login) = &login {
                headers.push(("Authorization", login.as_str()));
            }
            if let Some(kind) = request.content_type {
                headers.push(("Content-Type", kind));
            }
            let body = (!request.body.is_empty()).then_some(request.body.as_slice());
            let asked = http.request(request.method, &request.url, &headers, body);
            futures_executor::block_on(asked).map_err(|error| format!("{error:?}"))
        },
    ))
}

/// The transport for `server` (such as `https://sync.example.internal`),
/// adding the certificate authorities in `ca_pem` (PEM) to the public roots.
pub fn http_transport(
    server: &str,
    vault: VaultId,
    token: &str,
    ca_pem: Option<&[u8]>,
) -> Result<HttpTransport, String> {
    let roots = trusted_roots(ca_pem)?;
    Ok(ApiTransport::new(
        UreqHttp::new(roots),
        server,
        vault,
        token,
    ))
}

impl Http for UreqHttp {
    async fn request(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>), SyncError> {
        let failed = |error: ureq::Error| SyncError::Transport(error.to_string());
        self.retry_after.set(None);
        let mut request = ureq::http::Request::builder().method(method).uri(url);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let request = request
            .body(body.unwrap_or_default().to_vec())
            .map_err(|error| SyncError::Transport(error.to_string()))?;
        let mut response = self.agent.run(request).map_err(failed)?;
        let status = response.status().as_u16();
        self.retry_after.set(
            response
                .headers()
                .get("retry-after")
                .and_then(|value| value.to_str().ok())
                .and_then(parse_retry_after),
        );
        let body = response
            .body_mut()
            .with_config()
            .limit(pkm_sync::api::MAX_RESPONSE_BYTES as u64)
            .read_to_vec()
            .map_err(failed)?;
        Ok((status, body))
    }
}

/// A `Retry-After` delta-seconds value, capped at one hour. HTTP dates and
/// anything else are ignored, so callers fall back to their own backoff.
fn parse_retry_after(value: &str) -> Option<u64> {
    let text = value.trim();
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse::<u64>().ok().map(|seconds| seconds.min(3600))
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
    let mut roots = rustls::RootCertStore::empty();
    for certificate in &certificates {
        roots
            .add(rustls::pki_types::CertificateDer::from(
                certificate.der().to_vec(),
            ))
            .map_err(|error| format!("invalid certificate: {error}"))?;
    }
    Ok(certificates)
}

/// Reads and validates a PEM CA file. Errors name the file and never include
/// certificate contents.
pub fn ca_pem_from_file(path: &Path) -> Result<Vec<u8>, String> {
    let pem = fs::read(path).map_err(|error| format!("{}: {error}", path.display()))?;
    parse_ca(&pem).map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(pem)
}

/// The CA source for the client: an explicit file, or `SSL_CERT_FILE` when no
/// explicit file is given. `None` keeps the normal public roots.
pub fn ca_pem_from_path(path: Option<&Path>) -> Result<Option<Vec<u8>>, String> {
    if let Some(path) = path {
        return ca_pem_from_file(path).map(Some);
    }
    if let Some(path) = std::env::var_os("SSL_CERT_FILE")
        && !path.is_empty()
    {
        return ca_pem_from_file(Path::new(&path)).map(Some);
    }
    Ok(None)
}

/// The public roots plus any private CA certificates. `None` means the
/// normal ureq public roots.
pub fn trusted_roots(
    ca_pem: Option<&[u8]>,
) -> Result<Option<Vec<ureq::tls::Certificate<'static>>>, String> {
    let Some(pem) = ca_pem else {
        return Ok(None);
    };
    let mut roots = Vec::with_capacity(webpki_root_certs::TLS_SERVER_ROOT_CERTS.len());
    for certificate in webpki_root_certs::TLS_SERVER_ROOT_CERTS {
        roots.push(ureq::tls::Certificate::from_der(certificate.as_ref()).to_owned());
    }
    roots.extend(parse_ca(pem)?);
    Ok(Some(roots))
}

// ----- State store -----

/// Sync state in a private directory outside the vault: `state.json`,
/// merge bases under `bases/`, the revisions of those given up under `seen/`, and the outbox under `outgoing/`. Every file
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

fn shard_name(shard: &str) -> Result<&str, SyncError> {
    if shard.len() == 2 && shard.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(shard)
    } else {
        Err(SyncError::State(format!("not a part of the list: {shard}")))
    }
}

impl FileStateStore {
    /// Another handle on the same state root, without taking the owner
    /// lock (the running service owns it). Used by the service's
    /// conflict list/resolve calls, which another service thread gates.
    pub fn clone_for_service(&self) -> Self {
        Self {
            root: self.root.clone(),
            _owner: None,
        }
    }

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
        match pkm_vault_fs::file_lock::try_lock(&lock) {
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

    /// The device's X25519 wrapping secret, generated once in the private
    /// state folder. The public half is registered with the server.
    pub fn wrapping_key(&self) -> Result<WrappingKey, SyncError> {
        let path = self.root.join("wrapping.key");
        if let Some(bytes) = read_optional(&path).map_err(state_error)? {
            if let Ok(text) = std::str::from_utf8(&bytes)
                && let Some(key) = WrappingKey::from_hex(text.trim())
            {
                return Ok(key);
            }
            return Err(SyncError::State("wrapping.key is invalid".into()));
        }
        let key = WrappingKey::generate().map_err(state_error)?;
        self.save_wrapping_key(&key)?;
        Ok(key)
    }

    /// The rotation checkpoint, if a rotation is in progress or complete.
    pub fn load_rotation(&self) -> Result<Option<Vec<u8>>, SyncError> {
        read_optional(&self.root.join("rotation.json")).map_err(state_error)
    }

    pub fn save_rotation(&self, bytes: &[u8]) -> Result<(), SyncError> {
        write_durably(&self.root, "rotation.json", bytes).map_err(state_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(
                self.root.join("rotation.json"),
                fs::Permissions::from_mode(0o600),
            );
        }
        Ok(())
    }

    pub fn rotation_pending(&self) -> bool {
        match self.load_rotation() {
            Ok(Some(bytes)) => rotation::checkpoint_pending(&bytes),
            _ => false,
        }
    }

    /// The device's Ed25519 signing secret, generated once beside the
    /// wrapping key (`signing.key`, hex, 0600). Signs chain ops, epoch
    /// publications and wrapping registrations (docs 4.9).
    pub fn signing_key(&self) -> Result<DeviceSigningKey, SyncError> {
        let path = self.root.join("signing.key");
        if let Some(bytes) = read_optional(&path).map_err(state_error)? {
            if let Ok(text) = std::str::from_utf8(&bytes)
                && let Some(key) = DeviceSigningKey::from_hex(text.trim())
            {
                return Ok(key);
            }
            return Err(SyncError::State("signing.key is invalid".into()));
        }
        let key = DeviceSigningKey::generate().map_err(state_error)?;
        self.save_signing_key(&key)?;
        Ok(key)
    }

    pub fn save_signing_key(&self, key: &DeviceSigningKey) -> Result<(), SyncError> {
        write_durably(&self.root, "signing.key", key.to_hex().as_bytes()).map_err(state_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(
                self.root.join("signing.key"),
                fs::Permissions::from_mode(0o600),
            );
        }
        Ok(())
    }

    /// The pinned key-chain trust (`trust.json`), if this device has
    /// claimed or paired into a chained vault.
    pub fn load_trust(&self) -> Result<Option<PinnedTrust>, SyncError> {
        match read_optional(&self.root.join("trust.json")).map_err(state_error)? {
            Some(bytes) => Ok(Some(serde_json::from_slice(&bytes).map_err(state_error)?)),
            None => Ok(None),
        }
    }

    pub fn save_trust(&self, trust: &PinnedTrust) -> Result<(), SyncError> {
        let bytes = serde_json::to_vec(trust).map_err(state_error)?;
        write_durably(&self.root, "trust.json", &bytes).map_err(state_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(
                self.root.join("trust.json"),
                fs::Permissions::from_mode(0o600),
            );
        }
        Ok(())
    }

    /// Epoch keys unwrapped from the recovery-kit wraps at restore time
    /// (`epoch-keys.json`, epoch hex to key hex, 0600). A device admitted
    /// by pairing receives wraps for the epochs that exist then, and
    /// future rotations wrap for it directly; a device restored from
    /// the kit instead unwraps every existing epoch from its recovery
    /// wrap once and keeps the keys here. Empty for ordinary devices.
    pub fn load_epoch_keys(
        &self,
    ) -> Result<std::collections::BTreeMap<pkm_sync::KeyEpoch, pkm_sync::VaultKey>, SyncError> {
        let mut out = std::collections::BTreeMap::new();
        let Some(bytes) = read_optional(&self.root.join("epoch-keys.json")).map_err(state_error)?
        else {
            return Ok(out);
        };
        let map: std::collections::BTreeMap<String, String> =
            serde_json::from_slice(&bytes).map_err(state_error)?;
        for (epoch, key) in map {
            if key.len() != 64 {
                return Err(SyncError::State("epoch-keys.json is invalid".into()));
            }
            let epoch: pkm_sync::KeyEpoch = epoch
                .parse()
                .map_err(|_| SyncError::State("epoch-keys.json is invalid".into()))?;
            let raw = [0u8; 32];
            let raw_bytes = (0..32).try_fold(raw, |mut acc, i| {
                let pair = key.get(i * 2..i * 2 + 2)?;
                acc[i] = u8::from_str_radix(pair, 16).ok()?;
                Some(acc)
            });
            let Some(raw) = raw_bytes else {
                return Err(SyncError::State("epoch-keys.json is invalid".into()));
            };
            out.insert(epoch, pkm_sync::VaultKey::from_bytes(raw));
        }
        Ok(out)
    }

    pub fn save_epoch_keys(
        &self,
        keys: &std::collections::BTreeMap<pkm_sync::KeyEpoch, pkm_sync::VaultKey>,
    ) -> Result<(), SyncError> {
        let mut map = std::collections::BTreeMap::new();
        for (epoch, key) in keys {
            let hex: String = key.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
            map.insert(epoch.to_string(), hex);
        }
        let bytes = serde_json::to_vec(&map).map_err(state_error)?;
        write_durably(&self.root, "epoch-keys.json", &bytes).map_err(state_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(
                self.root.join("epoch-keys.json"),
                fs::Permissions::from_mode(0o600),
            );
        }
        Ok(())
    }

    /// Saves the private half from pairing. The state folder is private; the
    /// file is made 0600 as well.
    pub fn save_wrapping_key(&self, key: &WrappingKey) -> Result<(), SyncError> {
        write_durably(&self.root, "wrapping.key", key.to_hex().as_bytes()).map_err(state_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(
                self.root.join("wrapping.key"),
                fs::Permissions::from_mode(0o600),
            );
        }
        Ok(())
    }
}

impl StateStore for FileStateStore {
    async fn load(&self) -> Result<Option<SyncState>, SyncError> {
        read_optional(&self.root.join("state.json"))
            .map_err(state_error)?
            .map(|bytes| serde_json::from_slice(&bytes).map_err(state_error))
            .transpose()
    }

    async fn save(&self, state: &SyncState) -> Result<(), SyncError> {
        let bytes = serde_json::to_vec(state).map_err(state_error)?;
        write_durably(&self.root, "state.json", &bytes).map_err(state_error)
    }

    async fn save_base(&self, revision: &str, bytes: &[u8]) -> Result<(), SyncError> {
        let name = hex_name(revision)?;
        let directory = self.root.join("bases");
        if directory.join(name).exists() {
            return Ok(());
        }
        write_durably(&directory, name, bytes).map_err(state_error)
    }

    async fn load_base(&self, revision: &str) -> Result<Option<Vec<u8>>, SyncError> {
        let name = hex_name(revision)?;
        read_optional(&self.root.join("bases").join(name)).map_err(state_error)
    }

    async fn list_bases(&self) -> Result<Vec<String>, SyncError> {
        let entries = match fs::read_dir(self.root.join("bases")) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(state_error(error)),
        };
        let mut names = Vec::new();
        for entry in entries {
            let name = entry.map_err(state_error)?.file_name();
            if let Some(name) = name.to_str().filter(|name| hex_name(name).is_ok()) {
                names.push(name.to_owned());
            }
        }
        Ok(names)
    }

    async fn remove_base(&self, revision: &str) -> Result<(), SyncError> {
        let name = hex_name(revision)?;
        match fs::remove_file(self.root.join("bases").join(name)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(state_error(error)),
            _ => Ok(()),
        }
    }

    async fn load_seen(&self, shard: &str) -> Result<Vec<u8>, SyncError> {
        let name = shard_name(shard)?;
        let seen = read_optional(&self.root.join("seen").join(name)).map_err(state_error)?;
        Ok(seen.unwrap_or_default())
    }

    async fn save_seen(&self, shard: &str, bytes: &[u8]) -> Result<(), SyncError> {
        write_durably(&self.root.join("seen"), shard_name(shard)?, bytes).map_err(state_error)
    }

    async fn save_outgoing(&self, blob: BlobId, bytes: &[u8]) -> Result<(), SyncError> {
        write_durably(&self.root.join("outgoing"), &blob.to_string(), bytes).map_err(state_error)
    }

    async fn load_outgoing(&self, blob: BlobId) -> Result<Vec<u8>, SyncError> {
        read_optional(&self.root.join("outgoing").join(blob.to_string()))
            .map_err(state_error)?
            .ok_or_else(|| SyncError::State(format!("outgoing blob {blob} is missing")))
    }

    async fn clear_outgoing(&self) -> Result<(), SyncError> {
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
    /// Files kept here for what is in them, at the last listing.
    left_out: std::sync::Mutex<Vec<String>>,
}

impl<'a> VaultReplica<'a> {
    /// A replica that leaves files larger than `max_file_bytes` on this
    /// device (`None`: no limit).
    pub fn new(vault: &'a Vault, max_file_bytes: Option<u64>) -> Self {
        Self {
            vault,
            max_file_bytes,
            oversized: std::sync::Mutex::new(Vec::new()),
            left_out: std::sync::Mutex::new(Vec::new()),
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
    async fn list(&self) -> Result<Vec<(String, String)>, SyncError> {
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
        *self
            .left_out
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = listing.left_out;
        Ok(listing
            .files
            .into_iter()
            .map(|(path, revision)| (path, revision.to_string()))
            .collect())
    }

    async fn oversized(&self) -> Result<Vec<String>, SyncError> {
        Ok(self
            .oversized
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone())
    }

    async fn left_out(&self) -> Result<Vec<String>, SyncError> {
        Ok(self
            .left_out
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone())
    }

    async fn hides(&self) -> Result<bool, SyncError> {
        self.vault.sync_took_away().map_err(SyncError::Replica)
    }

    async fn stop_hiding(&self) -> Result<(), SyncError> {
        self.vault.sync_mark_away(false).map_err(vault_error)
    }

    async fn read(&self, path: &str) -> Result<Vec<u8>, SyncError> {
        self.vault.sync_read(path).map_err(vault_error)
    }

    async fn write(
        &self,
        path: &str,
        bytes: &[u8],
        expected: Option<&str>,
    ) -> Result<(), SyncError> {
        let expected = expected.map(revision).transpose()?;
        self.vault
            .sync_write(path, bytes, expected)
            .map_err(vault_error)
    }

    async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), SyncError> {
        self.vault
            .sync_rename(from, to, revision(expected)?)
            .map_err(vault_error)
    }

    async fn delete(&self, path: &str, expected: &str) -> Result<(), SyncError> {
        self.vault
            .sync_delete(path, revision(expected)?)
            .map_err(vault_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_invalid_ca_file_names_the_file_and_hides_its_contents() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ca.pem");
        let secret = "-----BEGIN CERTIFICATE-----\nnot a certificate\n-----END CERTIFICATE-----";
        std::fs::write(&path, secret).unwrap();
        let error = ca_pem_from_file(&path).unwrap_err();
        assert!(error.contains("ca.pem"), "{error}");
        assert!(error.to_lowercase().contains("pem"), "{error}");
        assert!(!error.contains("not a certificate"), "{error}");
    }
}
