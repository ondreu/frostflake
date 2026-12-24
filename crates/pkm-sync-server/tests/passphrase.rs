//! Vaults that open with a passphrase alone (docs/crypto.md 4.12): two of
//! them on one server, and a server whose database is from before.

use std::{net::SocketAddr, path::Path, time::Duration};

use base64::Engine;
use pkm_sync::{DeviceId, chain::ChainOp};
use pkm_sync_keys::signing::DeviceSigningKey;
use pkm_sync_server::{
    api::{Server, router},
    store::{PassphraseBox, SETUP_FILE, Store, StoreError},
};
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};

const RECOVERY: &str = "abababababababababababababababababababababababababababababababab";

fn sha256(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn database(root: &Path) -> Connection {
    Connection::open(root.join("sync.sqlite3")).unwrap()
}

fn setup_code(root: &Path, code: &str) {
    database(root)
        .execute(
            "INSERT INTO setup_codes (code_sha256, created_at) VALUES (?1, 0)",
            [sha256(code)],
        )
        .unwrap();
}

fn genesis(seed: u8) -> ChainOp {
    let owner = DeviceSigningKey::from_bytes([seed; 32]);
    let device = DeviceSigningKey::from_bytes([seed + 1; 32]);
    owner.sign_create(
        &owner.public_hex(),
        DeviceId::from_bytes([seed; 16]),
        &device.public_hex(),
        &"aa".repeat(32),
    )
}

fn sealed(shown: &str, fill: u8) -> PassphraseBox {
    PassphraseBox {
        shown: shown.repeat(32),
        sealed: vec![fill; 72],
    }
}

fn claim(store: &Store, code: &str, seed: u8, sealed: &PassphraseBox) -> Result<(), StoreError> {
    store
        .setup_vault(
            code,
            "Desktop",
            Some(RECOVERY),
            Some(sealed),
            &genesis(seed),
        )
        .map(|_| ())
}

fn count(root: &Path, table: &str) -> i64 {
    database(root)
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
}

#[test]
fn a_second_vault_with_the_same_passphrase_changes_nothing() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    setup_code(root.path(), "first");
    setup_code(root.path(), "second");
    let (ours, theirs) = (sealed("cd", 1), sealed("cd", 2));
    claim(&store, "first", 1, &ours).unwrap();
    assert!(matches!(
        claim(&store, "second", 11, &theirs),
        Err(StoreError::PassphraseTaken)
    ));
    // The passphrase still opens the first vault, and nothing is left of the
    // second one.
    assert_eq!(store.passphrase_box(&ours.shown).unwrap(), ours.sealed);
    for table in ["vaults", "devices", "chain_ops", "passphrase_boxes"] {
        assert_eq!(count(root.path(), table), 1, "{table}");
    }
    // Its setup code is not used up.
    let other = sealed("ef", 2);
    claim(&store, "second", 11, &other).unwrap();
    assert_eq!(store.passphrase_box(&other.shown).unwrap(), other.sealed);
    assert_eq!(store.passphrase_box(&ours.shown).unwrap(), ours.sealed);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_taken_passphrase_is_told_over_http() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    setup_code(root.path(), "first");
    setup_code(root.path(), "second");
    claim(&store, "first", 1, &sealed("cd", 1)).unwrap();
    let server = Server::new(store, Vec::new());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = router(server.clone()).into_make_service_with_connect_info::<SocketAddr>();
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (status, body) = tokio::task::block_in_place(|| {
        let mut answer = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(10)))
            .build()
            .new_agent()
            .post(format!("{base}/v1/setup"))
            .header("content-type", "application/json")
            .send(
                serde_json::json!({
                    "setup_code": "second",
                    "device_name": "Desktop",
                    "recovery_public": RECOVERY,
                    "passphrase": {
                        "shown": "cd".repeat(32),
                        "sealed": base64::engine::general_purpose::STANDARD.encode([2; 72]),
                    },
                    "chain": genesis(11),
                })
                .to_string(),
            )
            .unwrap();
        let status = answer.status().as_u16();
        (status, answer.body_mut().read_to_string().unwrap())
    });
    server.stop_waiting();
    task.abort();
    assert_eq!(status, 409, "{body}");
    assert!(body.contains("passphrase_taken"), "{body}");
}

/// A server that is updated keeps its vault, and can then hold one that a
/// passphrase opens. The old tables are a copy of the last release's.
#[test]
fn a_database_from_before_keeps_its_vault_and_takes_passphrases() {
    let root = tempfile::tempdir().unwrap();
    let vault = pkm_sync::VaultId::from_bytes([7; 16]);
    let device = DeviceId::from_bytes([8; 16]);
    {
        let old = database(root.path());
        old.pragma_update(None, "journal_mode", "WAL").unwrap();
        old.execute_batch(include_str!("fixtures/before-passphrases.sql"))
            .unwrap();
        old.execute(
            "INSERT INTO vaults VALUES (?1, 3, ?2, ?3)",
            params![vault.to_string(), RECOVERY, "cc".repeat(32)],
        )
        .unwrap();
        old.execute(
            "INSERT INTO devices (token_sha256, device_id, vault_id, name) VALUES (?1, ?2, ?3, 'Old')",
            params![sha256("token"), device.to_string(), vault.to_string()],
        )
        .unwrap();
    }
    std::fs::create_dir_all(root.path().join("blobs")).unwrap();
    let salt = {
        let store = Store::open(root.path()).unwrap();
        assert_eq!(store.authenticate(vault, "token").unwrap(), device);
        assert_eq!(
            store.ensure_setup_code().unwrap(),
            None,
            "it is claimed already"
        );
        assert!(!root.path().join(SETUP_FILE).exists());
        let salt = store.recovery_salt().unwrap();
        assert_eq!(salt.len(), 32);
        assert!(matches!(
            store.passphrase_box(&"cd".repeat(32)),
            Err(StoreError::NotFound)
        ));
        setup_code(root.path(), "next");
        claim(&store, "next", 1, &sealed("cd", 1)).unwrap();
        salt
    };
    // Both are there after a restart, and the salt is the same: another one
    // would lock every passphrase out.
    let store = Store::open(root.path()).unwrap();
    assert_eq!(store.recovery_salt().unwrap(), salt);
    assert_eq!(store.passphrase_box(&"cd".repeat(32)).unwrap(), [1; 72]);
    assert_eq!(store.authenticate(vault, "token").unwrap(), device);
    let kept: (i64, String) = database(root.path())
        .query_row(
            "SELECT sequence, recovery_public FROM vaults WHERE vault_id = ?1",
            [vault.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(kept, (3, RECOVERY.to_owned()));
}
