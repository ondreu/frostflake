//! The sync settings file shared by `pkm-sync-client` and `pkm-mcp --sync`,
//! and the private files it names.

use std::path::{Path, PathBuf};

use pkm_sync::{VaultId, VaultKey};
use serde::Deserialize;

/// What a device needs to sync a vault. Holds the token and the key, so it
/// has no `Debug` and is never printed.
#[derive(Clone)]
pub struct SyncConfig {
    pub server: String,
    pub vault_id: VaultId,
    pub device: String,
    pub token: String,
    pub key: VaultKey,
    /// This device's server device id (docs 4.9), when known. Hosts that
    /// claimed or paired with a chain persist it; CLI/MCP settings may
    /// omit it and stay unchained (epoch 0 only).
    pub device_id: Option<pkm_sync::DeviceId>,
    /// The replica's private state directory, outside the vault.
    pub state: PathBuf,
    /// Certificate authorities (PEM) that HTTPS trusts instead of the public
    /// web roots, for a server with a private certificate.
    pub ca_pem: Option<Vec<u8>>,
    /// Files larger than this stay on this device; `None` means no limit.
    pub max_file_bytes: Option<u64>,
}

impl SyncConfig {
    /// The transport these settings describe.
    pub fn transport(&self) -> crate::HttpTransport {
        crate::http_transport(
            &self.server,
            self.vault_id,
            &self.token,
            self.ca_pem.as_deref(),
        )
        .expect("the CA file was checked when the settings were loaded")
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    server: String,
    vault_id: String,
    device: String,
    #[serde(default)]
    device_id: Option<String>,
    token_file: PathBuf,
    key_file: PathBuf,
    state: PathBuf,
    #[serde(default)]
    ca_file: Option<PathBuf>,
    /// The size limit in MiB; 0 means no limit. Default 100.
    #[serde(default)]
    max_file_mb: Option<u64>,
}

impl SyncConfig {
    /// Reads a JSON settings file such as
    ///
    /// ```json
    /// {"server": "https://sync.example.internal", "vault_id": "…",
    ///  "device": "nas", "token_file": "token", "key_file": "key",
    ///  "state": "state", "ca_file": "ca.pem"}
    /// ```
    ///
    /// `ca_file` is optional: without it HTTPS trusts the public web roots.
    /// `max_file_mb` (default 100, 0 for none) is the size limit: larger
    /// files stay on this device.
    ///
    /// Relative paths are relative to the file's folder. The settings file,
    /// the token file, and the key file must be private (mode 0600 on Unix).
    /// Errors name files and fields, never their secret contents.
    pub fn load(path: &Path) -> Result<Self, String> {
        let text = read_private(path)?;
        let file: File =
            serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))?;
        let folder = path.parent().unwrap_or(Path::new("."));
        let resolve = |relative: PathBuf| folder.join(relative);
        if file.server.trim().is_empty() || file.device.trim().is_empty() {
            return Err(format!(
                "{}: server and device must not be empty",
                path.display()
            ));
        }
        if !secure_server(&file.server) {
            return Err(format!(
                "{}: plain http:// is only allowed for loopback servers; use https://",
                path.display()
            ));
        }
        Ok(Self {
            server: file.server,
            vault_id: file
                .vault_id
                .parse()
                .map_err(|_| format!("{}: invalid vault_id", path.display()))?,
            device: file.device,
            token: read_private(&resolve(file.token_file))?,
            key: parse_key(&read_private(&resolve(file.key_file))?)?,
            device_id: match &file.device_id {
                Some(text) => Some(
                    text.parse()
                        .map_err(|_| format!("{}: invalid device_id", path.display()))?,
                ),
                None => None,
            },
            state: resolve(file.state),
            max_file_bytes: match file.max_file_mb {
                None => Some(crate::DEFAULT_MAX_FILE_BYTES),
                Some(0) => None,
                Some(mebibytes) => Some(
                    mebibytes
                        .checked_mul(1 << 20)
                        .ok_or_else(|| format!("{}: max_file_mb is too large", path.display()))?,
                ),
            },
            ca_pem: match file.ca_file {
                Some(ca) => Some(crate::ca_pem_from_file(&resolve(ca))?),
                None => None,
            },
        })
    }
}

/// Whether `server` may carry the bearer token: HTTPS anywhere, or plain
/// HTTP only on loopback. A bare host counts as `http://host`.
fn secure_server(server: &str) -> bool {
    let server = server.trim();
    if server.starts_with("https://") {
        return true;
    }
    let host = server.strip_prefix("http://").unwrap_or(server);
    let host = host.split('/').next().unwrap_or("");
    let host = host.rsplit('@').next().unwrap_or(host);
    let host = if host.starts_with('[') {
        host.split(']')
            .next()
            .unwrap_or(host)
            .trim_start_matches('[')
    } else {
        host.split(':').next().unwrap_or(host)
    };
    host.eq_ignore_ascii_case("localhost") || host == "::1" || is_ipv4_loopback(host)
}

/// Whether `host` is a numeric IPv4 loopback address (127.0.0.0/8) --
/// a hostname that merely starts with "127." is not loopback.
fn is_ipv4_loopback(host: &str) -> bool {
    let mut parts = host.split('.');
    let Some(first) = parts.next() else {
        return false;
    };
    if first != "127" {
        return false;
    }
    parts.all(|part| {
        !part.is_empty()
            && part.len() <= 3
            && part.bytes().all(|byte| byte.is_ascii_digit())
            && part.parse::<u16>().is_ok_and(|value| value <= 255)
    }) && host.matches('.').count() == 3
}

/// Reads a file that must be private (no group or other permissions on
/// Unix), trimmed.
pub fn read_private(path: &Path) -> Result<String, String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(path)
            .map_err(|error| format!("{}: {error}", path.display()))?
            .permissions()
            .mode();
        if mode & 0o077 != 0 {
            return Err(format!("{} must be private (chmod 600)", path.display()));
        }
    }
    std::fs::read_to_string(path)
        .map(|text| text.trim().to_owned())
        .map_err(|error| format!("{}: {error}", path.display()))
}

/// A vault key written as 64 hex digits.
pub fn parse_key(text: &str) -> Result<VaultKey, String> {
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("the key file must hold 64 hex digits".into());
    }
    let mut bytes = [0u8; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16)
            .map_err(|error| error.to_string())?;
    }
    Ok(VaultKey::from_bytes(bytes))
}
