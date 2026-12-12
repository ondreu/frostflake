//! The sync settings file and the replica owner lock.

use std::{fs, io, path::Path};

use pkm_sync_native::{FileStateStore, SyncConfig};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const VAULT: &str = "0123456789abcdef0123456789abcdef";
/// A self-signed test CA certificate (public data only).
const CA: &str = "-----BEGIN CERTIFICATE-----
MIIBjTCCATOgAwIBAgIUWQ4TqsTSkEf1urgb8/Mi7l9p9xIwCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQUnVzdCBQS00gdGVzdCBDQTAgFw0yNjEyMDYxNjQzNDZaGA8y
MTI2MTExMjE2NDM0NlowGzEZMBcGA1UEAwwQUnVzdCBQS00gdGVzdCBDQTBZMBMG
ByqGSM49AgEGCCqGSM49AwEHA0IABJuU3dfcM6iJyxf4kVSWHnDjkJ8/maiktJxh
AMIVd4goUr+iEv9dBAR8Kexm6aw0eqpfanfw4pGK3Q+iUlWN4RKjUzBRMB0GA1Ud
DgQWBBSOcP/3GcgKJQsBme6XO8OV3af0RzAfBgNVHSMEGDAWgBSOcP/3GcgKJQsB
me6XO8OV3af0RzAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIQCm
M/JQql9V4i4IGWlsuD6WBT1jxgfExQUOIQd8gE9OSgIgCK+7Ht2P9RcuDZLNt1uP
vSuSSxMHq+vzQw0hYImWUgo=
-----END CERTIFICATE-----\n";

fn private(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
    }
}

fn settings(folder: &Path, vault_id: &str) -> std::path::PathBuf {
    let file = folder.join("sync.json");
    private(
        &file,
        &format!(
            r#"{{"server": "http://127.0.0.1:1", "vault_id": "{vault_id}", "device": "NAS",
               "device_id": "fedcba9876543210fedcba9876543210",
                "token_file": "token", "key_file": "keys/key", "state": "state"}}"#
        ),
    );
    file
}

fn folder_with_secrets() -> tempfile::TempDir {
    let folder = tempfile::tempdir().unwrap();
    fs::create_dir(folder.path().join("keys")).unwrap();
    private(&folder.path().join("token"), "secret-token\n");
    private(&folder.path().join("keys/key"), KEY);
    folder
}

#[test]
fn settings_resolve_relative_paths_and_hide_secrets_in_errors() {
    let folder = folder_with_secrets();
    let config = SyncConfig::load(&settings(folder.path(), VAULT)).unwrap();
    assert_eq!(config.token, "secret-token");
    assert_eq!(config.vault_id.to_string(), VAULT);
    assert_eq!(config.device, "NAS");
    assert_eq!(config.state, folder.path().join("state"));
    assert_eq!(config.max_file_bytes, Some(100 << 20));

    let error = SyncConfig::load(&settings(folder.path(), "nope"))
        .err()
        .unwrap();
    assert!(error.contains("invalid vault_id"), "{error}");
    private(&folder.path().join("keys/key"), "short-secret");
    let error = SyncConfig::load(&settings(folder.path(), VAULT))
        .err()
        .unwrap();
    assert!(
        error.contains("64 hex digits") && !error.contains("short-secret"),
        "{error}"
    );
}

#[test]
fn unknown_settings_are_refused() {
    let folder = folder_with_secrets();
    let file = folder.path().join("sync.json");
    private(
        &file,
        &format!(
            r#"{{"server": "http://127.0.0.1:1", "vault_id": "{VAULT}", "device": "NAS",
                "device_id": "fedcba9876543210fedcba9876543210",
                "token_file": "token", "key_file": "keys/key", "state": "state",
                "token": "inline"}}"#
        ),
    );
    let error = SyncConfig::load(&file).err().unwrap();
    assert!(error.contains("unknown field"), "{error}");
}

#[cfg(unix)]
#[test]
fn settings_and_secrets_must_be_private() {
    use std::os::unix::fs::PermissionsExt;
    let folder = folder_with_secrets();
    let file = settings(folder.path(), VAULT);
    for path in [
        file.clone(),
        folder.path().join("token"),
        folder.path().join("keys/key"),
    ] {
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        let error = SyncConfig::load(&file).err().unwrap();
        assert!(error.contains("must be private"), "{error}");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    assert!(SyncConfig::load(&file).is_ok());
}

#[test]
fn a_replica_has_one_owner() {
    let folder = tempfile::tempdir().unwrap();
    let first = FileStateStore::open_owned(folder.path()).unwrap();
    let error = FileStateStore::open_owned(folder.path()).err().unwrap();
    assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
    // A plain open, as tests use, is not an owner.
    FileStateStore::open(folder.path()).unwrap();
    drop(first);
    FileStateStore::open_owned(folder.path()).unwrap();
}

#[test]
fn a_ca_file_is_optional_and_checked() {
    let folder = folder_with_secrets();
    let file = folder.path().join("sync.json");
    let with_ca = |ca: &str| {
        private(
            &file,
            &format!(
                r#"{{"server": "https://sync.example.internal", "vault_id": "{VAULT}",
                    "device": "NAS", "device_id": "fedcba9876543210fedcba9876543210", "token_file": "token", "key_file": "keys/key",
                    "state": "state", "ca_file": "{ca}"}}"#
            ),
        );
    };
    with_ca("ca.pem");
    fs::write(folder.path().join("ca.pem"), CA).unwrap();
    let config = SyncConfig::load(&file).unwrap();
    assert_eq!(config.ca_pem.as_deref(), Some(CA.as_bytes()));
    config.transport();
    fs::write(folder.path().join("ca.pem"), "not a certificate").unwrap();
    let error = SyncConfig::load(&file).err().unwrap();
    assert!(error.contains("no certificate"), "{error}");
    with_ca("missing.pem");
    let error = SyncConfig::load(&file).err().unwrap();
    assert!(error.contains("missing.pem"), "{error}");
    assert!(
        SyncConfig::load(&settings(folder.path(), VAULT))
            .unwrap()
            .ca_pem
            .is_none()
    );
}

/// Regression (crypto review 2026-12-11): the settings file carries the
/// bearer token over `server`, so plain HTTP off loopback must be refused
/// at load time instead of leaking the token in cleartext.
#[test]
fn plain_http_off_loopback_is_refused() {
    let folder = folder_with_secrets();
    let file = folder.path().join("sync.json");
    let with_server = |server: &str| {
        private(
            &file,
            &format!(
                r#"{{"server": "{server}", "vault_id": "{VAULT}", "device": "NAS",
                    "device_id": "fedcba9876543210fedcba9876543210",
                    "token_file": "token", "key_file": "keys/key", "state": "state"}}"#
            ),
        );
        SyncConfig::load(&file)
    };
    for refused in [
        "http://sync.example.com",
        "http://192.168.1.10:8080",
        "sync.example.com:8080",
        "http://user@sync.example.com",
        "http://127.evil.example.com",
        "http://127.1",
    ] {
        let error = with_server(refused).err().unwrap();
        assert!(
            error.contains("plain http:// is only allowed for loopback"),
            "{refused}: {error}"
        );
    }
    for allowed in [
        "https://sync.example.com",
        "http://127.0.0.1:8080",
        "http://localhost:8080",
        "http://[::1]:8080",
        "127.0.0.1:8080",
    ] {
        assert!(with_server(allowed).is_ok(), "{allowed}");
    }
}

#[test]
fn the_size_limit_is_in_mebibytes_and_zero_turns_it_off() {
    let folder = folder_with_secrets();
    let file = folder.path().join("sync.json");
    let with_limit = |limit: &str| {
        private(
            &file,
            &format!(
                r#"{{"server": "http://127.0.0.1:1", "vault_id": "{VAULT}", "device": "NAS",
                    "device_id": "fedcba9876543210fedcba9876543210",
                    "token_file": "token", "key_file": "keys/key", "state": "state",
                    "max_file_mb": {limit}}}"#
            ),
        );
        SyncConfig::load(&file)
    };
    assert_eq!(with_limit("5").unwrap().max_file_bytes, Some(5 << 20));
    assert_eq!(with_limit("0").unwrap().max_file_bytes, None);
    assert!(with_limit("18446744073709551615").is_err());
}

#[test]
fn a_stopped_service_releases_the_replica() {
    use pkm_sync_native::service::SyncService;
    let folder = folder_with_secrets();
    let vault = tempfile::tempdir().unwrap();
    let config = SyncConfig::load(&settings(folder.path(), VAULT)).unwrap();
    let store = FileStateStore::open_owned(&config.state).unwrap();
    // The server is unreachable: the service retries with back-off.
    let service = SyncService::start(
        pkm_vault_fs::Vault::open(vault.path()).unwrap(),
        config,
        store,
    );
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert!(FileStateStore::open_owned(folder.path().join("state")).is_err());
    let started = std::time::Instant::now();
    service.stop();
    assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    // Released while the service value is still alive.
    FileStateStore::open_owned(folder.path().join("state")).unwrap();
    drop(service);
}
