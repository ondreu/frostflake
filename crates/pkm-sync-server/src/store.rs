//! The server's durable state: SQLite (WAL, `synchronous=FULL`) for vaults,
//! devices, versions, heads, and the sequence; blob files named by their
//! ciphertext hash. A version is inserted only when all of its blobs are
//! stored, and a push is applied whole or not at all.

use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use crate::mailbox::Mailboxes;
use base64::Engine as _;
use pkm_sync::{
    BlobId, ChainChange, ChainOp, Changes, Checkpoint, ConflictPublish, Content, DeviceId,
    DeviceWrapping, EpochInfo, EpochPublish, EpochPublishResult, Epochs, FileId, GcReport, Heads,
    KeyEpoch, Push, PushResult, Sequenced, Source, VaultId, Version, VersionId, WrappedKey,
    WrappingKeys,
    chain::{self, MemberKeys},
    envelope::MAX_BLOB,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Debug)]
pub enum StoreError {
    /// The vault does not exist or the token does not grant it; the two are
    /// indistinguishable on purpose.
    NotFound,
    /// Another vault on this server has the same recovery passphrase.
    PassphraseTaken,
    /// A pairing slot already exists for this vault, or a setup code was
    /// already used.
    Conflict,
    /// The pairing slot expired or was consumed.
    Gone,
    /// A message or a setup attempt exceeded its cap.
    TooMany,
    /// An epoch publish is malformed or contradicts the current chain.
    InvalidEpoch,
    /// The vault is already rotating, or the minimum publish interval has
    /// not elapsed. The number is the suggested retry delay in seconds.
    RateLimited(u64),
    /// A blob's bytes do not hash to its id, or it is too large.
    BadBlob,
    /// The token belongs to a web session whose lease has ended.
    SessionExpired,
    /// An approval names an invalid device kind or read-only flag.
    InvalidKind,
    /// A web-session approval has no lease, or one outside 1..=8 hours.
    InvalidLease,
    /// An approval's epoch wraps do not match the canonical epochs.
    InvalidWraps,
    Database(rusqlite::Error),
    Io(io::Error),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => formatter.write_str("not found"),
            Self::PassphraseTaken => formatter.write_str("passphrase taken"),
            Self::Conflict => formatter.write_str("conflict"),
            Self::Gone => formatter.write_str("gone"),
            Self::TooMany => formatter.write_str("too many"),
            Self::InvalidEpoch => formatter.write_str("invalid epoch"),
            Self::RateLimited(seconds) => write!(formatter, "rate limited for {seconds}s"),
            Self::BadBlob => formatter.write_str("blob does not match its id"),
            Self::SessionExpired => formatter.write_str("session expired"),
            Self::InvalidKind => formatter.write_str("invalid device kind"),
            Self::InvalidLease => formatter.write_str("invalid session lease"),
            Self::InvalidWraps => formatter.write_str("invalid epoch wraps"),
            Self::Database(error) => write!(formatter, "database: {error}"),
            Self::Io(error) => write!(formatter, "storage: {error}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

impl From<io::Error> for StoreError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

pub type Result<T> = std::result::Result<T, StoreError>;

/// The most versions one `changes` page holds, groups aside.
pub const MAX_PAGE: usize = 500;

/// The private bootstrap file the setup-code command reads. It is removed
/// after the first setup, so the code does not remain in the state folder.
pub const SETUP_FILE: &str = "setup-code";
/// One SPAKE2 frame plus one key-confirmation frame from the joiner.
const MAX_NEW_FRAMES: i64 = 2;

/// The longest lease a web session may get: 8 hours.
pub const MAX_SESSION_SECONDS: u64 = 8 * 60 * 60;

/// The most epoch wraps one approval or publish may name. A vault's device
/// count is far below this; the cap bounds the work a single request can
/// make the store do.
pub const MAX_WRAPS: usize = 1024;
/// The most base64 bytes one sealed key may have (8 KiB decoded, plus
/// padding and growth room).
const MAX_SEALED_CHARS: usize = 16 << 10;
/// The most chunks one version may name. Files are split into ~4 MiB
/// blobs, so this allows multi-terabyte files while bounding the JSON a
/// push can make the server parse and store.
pub const MAX_CHUNKS: usize = 1 << 20;
/// The most decoded bytes one version's metadata may hold. A real
/// metadata record is a few hundred bytes; the cap is generous.
pub const MAX_METADATA: usize = 64 << 10;
/// The longest inherit chain `with_sources` follows before it gives up.
/// A rename chain is short; the cap keeps a crafted cycle from looping.
const MAX_INHERIT_DEPTH: usize = 1024;

/// What kind of device a token belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DeviceKind {
    /// A durable device with a token that does not expire.
    Device,
    /// A temporary browser session with an absolute lease (web server mode).
    WebSession,
}

impl DeviceKind {
    fn as_sql(self) -> &'static str {
        match self {
            Self::Device => "device",
            Self::WebSession => "web-session",
        }
    }

    fn from_sql(text: &str) -> Self {
        if text == "web-session" {
            Self::WebSession
        } else {
            Self::Device
        }
    }
}

/// The device behind an accepted token.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Authenticated {
    pub device: DeviceId,
    pub kind: DeviceKind,
    pub read_only: bool,
    /// Unix seconds; `None` for a durable device.
    pub expires_at: Option<u64>,
}

/// How an approved pairing becomes a device.
#[derive(Clone, Debug, Default)]
pub struct Approval {
    /// `None` approves a durable device; `Some(seconds)` a web session.
    pub lease_seconds: Option<u64>,
    pub read_only: bool,
    /// One sealed key per non-root canonical epoch, for the new device.
    pub wraps: Vec<(KeyEpoch, String)>,
    /// The member-signed `Add` op admitting this device (durable only).
    pub chain_add: Option<ChainOp>,
    /// The joiner's Ed25519 signing public key (durable only).
    pub signing_public: Option<String>,
    /// The approving member device (must match the Add signer).
    pub approver: Option<DeviceId>,
}

/// A device shown in Settings → Sync. It never contains a token or key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DeviceInfo {
    pub device: DeviceId,
    pub name: String,
    pub revoked: bool,
    pub kind: DeviceKind,
    pub read_only: bool,
    pub expires_at: Option<u64>,
    pub created_at: u64,
    pub ended_at: Option<u64>,
    /// `active`, `expired` (a session past its lease), or `removed`.
    pub state: &'static str,
}

/// Reads "now" in unix seconds; replaceable in tests.
pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

/// The SQL condition for a device that may still sync, with `?now` bound.
const ACTIVE: &str = "revoked = 0 AND (expires_at IS NULL OR expires_at > ?now)";

/// A short-lived pairing slot. Its id is a capability for the new device.
#[derive(Clone, Debug)]
pub struct PairingSlot {
    pub slot: String,
    pub vault: VaultId,
    pub expires_at: u64,
}

/// One opaque PAKE frame, with its sender for the two clients.
#[derive(Clone, Debug)]
pub struct PairingFrame {
    pub seq: u64,
    pub sender: String,
    pub body: Vec<u8>,
}

/// The recovery words, sealed for a passphrase (docs/crypto.md 4.12).
pub struct PassphraseBox {
    /// What the passphrase's holder shows, 64 hex digits; only its hash is kept.
    pub shown: String,
    pub sealed: Vec<u8>,
}

/// A nonce, 32 sealed bytes and their tag.
const BOX_BYTES: usize = 24 + 32 + 16;

pub struct Store {
    mailbox: Mailboxes,
    database: Mutex<Connection>,
    root: PathBuf,
    clock: RwLock<Option<Clock>>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS vaults (
    vault_id TEXT PRIMARY KEY,
    sequence INTEGER NOT NULL,
    recovery_public TEXT,
    owner_signing_public TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS recovery_salt (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    salt BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS passphrase_boxes (
    shown_sha256 TEXT PRIMARY KEY,
    vault_id TEXT NOT NULL UNIQUE REFERENCES vaults,
    sealed BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS devices (
    token_sha256 TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    vault_id TEXT NOT NULL REFERENCES vaults,
    name TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    wrapping_public TEXT,
    signing_public TEXT,
    kind TEXT NOT NULL DEFAULT 'device' CHECK (kind IN ('device', 'web-session')),
    read_only INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT 0,
    ended_at INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS versions (
    vault_id TEXT NOT NULL REFERENCES vaults,
    seq INTEGER NOT NULL,
    version_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    body TEXT NOT NULL,
    device_id TEXT NOT NULL,
    PRIMARY KEY (vault_id, seq),
    UNIQUE (vault_id, version_id)
) STRICT;
CREATE TABLE IF NOT EXISTS heads (
    vault_id TEXT NOT NULL REFERENCES vaults,
    file_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    created_seq INTEGER NOT NULL,
    PRIMARY KEY (vault_id, file_id)
) STRICT;
CREATE TABLE IF NOT EXISTS blobs (
    vault_id TEXT NOT NULL REFERENCES vaults,
    blob_id TEXT NOT NULL,
    size INTEGER NOT NULL,
    key_epoch TEXT NOT NULL DEFAULT '00000000000000000000000000000000',
    created_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (vault_id, blob_id)
) STRICT;
CREATE INDEX IF NOT EXISTS heads_by_sequence ON heads (vault_id, seq);
CREATE TABLE IF NOT EXISTS epochs (
    vault_id TEXT NOT NULL REFERENCES vaults,
    epoch TEXT NOT NULL,
    parent TEXT,
    created_by TEXT NOT NULL,
    canonical INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    recovery TEXT,
    publisher TEXT,
    signature TEXT,
    wraps_digest TEXT,
    PRIMARY KEY (vault_id, epoch)
) STRICT;
CREATE TABLE IF NOT EXISTS chain_ops (
    vault_id TEXT NOT NULL REFERENCES vaults,
    op_id TEXT NOT NULL,
    body TEXT NOT NULL,
    inserted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (vault_id, op_id)
) STRICT;
CREATE TABLE IF NOT EXISTS checkpoints (
    vault_id TEXT NOT NULL REFERENCES vaults,
    signer TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (vault_id, signer)
) STRICT;
CREATE TABLE IF NOT EXISTS epoch_wraps (
    vault_id TEXT NOT NULL REFERENCES vaults,
    epoch TEXT NOT NULL,
    device_id TEXT NOT NULL,
    sealed TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (vault_id, epoch, device_id)
) STRICT;
CREATE INDEX IF NOT EXISTS epochs_by_parent ON epochs (vault_id, parent, canonical);
CREATE TABLE IF NOT EXISTS setup_codes (
    code_sha256 TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS pairings (
    slot TEXT PRIMARY KEY,
    vault_id TEXT NOT NULL REFERENCES vaults,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    state TEXT NOT NULL,
    new_started INTEGER NOT NULL DEFAULT 0,
    new_messages INTEGER NOT NULL DEFAULT 0,
    joiner_secret_sha256 TEXT,
    approved_device TEXT,
    device_public TEXT,
    device_name TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS conflict_records (
    vault_id TEXT NOT NULL REFERENCES vaults,
    file_id TEXT NOT NULL,
    pending_revision TEXT NOT NULL,
    shown_revision TEXT NOT NULL,
    other_revision TEXT NOT NULL,
    publisher TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (vault_id, file_id)
) STRICT;
CREATE TABLE IF NOT EXISTS pairing_messages (
    slot TEXT NOT NULL REFERENCES pairings,
    seq INTEGER NOT NULL,
    sender TEXT NOT NULL,
    body BLOB NOT NULL,
    PRIMARY KEY (slot, seq)
) STRICT;
CREATE INDEX IF NOT EXISTS pairings_by_vault ON pairings (vault_id, state);
";

impl Store {
    /// Opens or creates the store in `root`, a private directory.
    pub fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root.join("blobs"))?;
        let path = root.join("sync.sqlite3");
        private_database(&path)?;
        let connection = Connection::open(&path)?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        connection.pragma_update(None, "foreign_keys", "ON")?;
        connection.execute_batch(SCHEMA)?;
        Ok(Self {
            database: Mutex::new(connection),
            mailbox: Mailboxes::open(root)?,
            root: root.to_owned(),
            clock: RwLock::new(None),
        })
    }

    /// Replaces the clock (unix seconds), for tests of session expiry.
    pub fn set_clock(&self, clock: Clock) {
        *self
            .clock
            .write()
            .unwrap_or_else(|poison| poison.into_inner()) = Some(clock);
    }

    /// The mailboxes of groups that sync directly (docs/p2p.md).
    pub fn mailbox(&self) -> &Mailboxes {
        &self.mailbox
    }

    /// The store's current time in unix seconds.
    pub fn now(&self) -> u64 {
        match &*self
            .clock
            .read()
            .unwrap_or_else(|poison| poison.into_inner())
        {
            Some(clock) => clock(),
            None => now(),
        }
    }

    fn database(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.database
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    pub fn create_vault(&self) -> Result<VaultId> {
        let vault = VaultId::random().map_err(|error| io::Error::other(error.to_string()))?;
        self.database().execute(
            "INSERT INTO vaults (vault_id, sequence) VALUES (?1, 0)",
            [vault.to_string()],
        )?;
        Ok(vault)
    }

    /// Stores the recovery kit's public wrapping key with the vault. It is
    /// public material; the server never receives the kit or a private key.
    pub fn set_recovery_public(&self, vault: VaultId, public: &str) -> Result<()> {
        if public.len() != 64 || !public.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(StoreError::InvalidEpoch);
        }
        let changed = self.database().execute(
            "UPDATE vaults SET recovery_public = ?1 WHERE vault_id = ?2",
            params![public.to_ascii_lowercase(), vault.to_string()],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// Stores the vault owner (root) signing public key, claiming the
    /// chain (tests and CLI provisioning). Public material only.
    pub fn set_owner_signing_public(&self, vault: VaultId, public: &str) -> Result<()> {
        if public.len() != 64 || !public.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(StoreError::InvalidEpoch);
        }
        let changed = self.database().execute(
            "UPDATE vaults SET owner_signing_public = ?1 WHERE vault_id = ?2",
            params![public.to_ascii_lowercase(), vault.to_string()],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    pub fn recovery_public(&self, vault: VaultId) -> Result<Option<String>> {
        let found = self
            .database()
            .query_row(
                "SELECT recovery_public FROM vaults WHERE vault_id = ?1",
                [vault.to_string()],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?;
        Ok(found.flatten())
    }

    /// Provisions one device row carrying its pinned signing/wrapping
    /// keys (docs 4.9). Does not touch the chain; admit the device
    /// with a genesis/Add op via `setup_vault`/`append_chain_op`.
    pub fn add_device(
        &self,
        vault: VaultId,
        name: &str,
        device: DeviceId,
        signing_public: &str,
        wrapping_public: &str,
    ) -> Result<(DeviceId, String)> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        let out = insert_device_with_id(
            &transaction,
            vault,
            device,
            name,
            &NewDevice::durable(self.now()),
            Some(signing_public),
            Some(wrapping_public),
        )?;
        transaction.commit()?;
        Ok(out)
    }

    /// The setup code is made once, when the store has no vaults. Only its
    /// digest goes into SQLite; the private bootstrap file exists until the
    /// first `/v1/setup` and is then deleted.
    pub fn ensure_setup_code(&self) -> Result<Option<String>> {
        let database = self.database();
        let vaults: i64 =
            database.query_row("SELECT COUNT(*) FROM vaults", [], |row| row.get(0))?;
        if vaults > 0 {
            return Ok(None);
        }
        let path = self.root.join(SETUP_FILE);
        if path.exists() {
            return Ok(None);
        }
        // A stale digest without its file cannot be printed; replace it.
        database.execute("DELETE FROM setup_codes", [])?;
        let code = random_hex(32)?;
        database.execute(
            "INSERT INTO setup_codes (code_sha256, created_at) VALUES (?1, ?2)",
            params![digest(&code), now() as i64],
        )?;
        if let Err(error) = write_private(&path, &code) {
            let _ = database.execute(
                "DELETE FROM setup_codes WHERE code_sha256 = ?1",
                [digest(&code)],
            );
            return Err(error.into());
        }
        Ok(Some(code))
    }

    /// The setup code currently in the private bootstrap file, if any.
    pub fn setup_code(&self) -> Result<Option<String>> {
        match fs::read_to_string(self.root.join(SETUP_FILE)) {
            Ok(text) => Ok(Some(text.trim().to_owned())),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Uses a setup code once: creates a vault and its first device. The
    /// caller keeps the key locally; the server never receives it.
    /// Legacy form without a key chain (CLI provisioning): the caller
    /// supplies the device id via `setup_vault_with_chain` to claim
    /// trust; this form creates no chain and the device cannot rotate.
    /// Uses a setup code once, claiming the vault's key chain: the
    /// caller-supplied `Create` op is verified (root signer over the
    /// device's pinned signing/wrapping keys) and stored atomically
    /// with the vault, its first device and the owner public key.
    /// Every vault has a chain from setup on (docs 4.9); there is no
    /// chain-less setup.
    pub fn setup_vault(
        &self,
        code: &str,
        name: &str,
        recovery_public: Option<&str>,
        passphrase: Option<&PassphraseBox>,
        chain: &ChainOp,
    ) -> Result<(VaultId, DeviceId, String)> {
        if let Some(offered) = passphrase
            && (!valid_hex_pub(&offered.shown)
                || offered.sealed.len() != BOX_BYTES
                || recovery_public.is_none())
        {
            return Err(StoreError::InvalidEpoch);
        }
        if let Some(public) = recovery_public
            && (public.len() != 64 || !public.bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            return Err(StoreError::InvalidEpoch);
        }
        let hash = digest(code);
        let mut database = self.database();
        let transaction = database.transaction()?;
        let known: Option<i64> = transaction
            .query_row(
                "SELECT 1 FROM setup_codes WHERE code_sha256 = ?1",
                [&hash],
                |row| row.get(0),
            )
            .optional()?;
        if known.is_none() {
            return Err(StoreError::NotFound);
        }
        let vault = VaultId::random().map_err(random_error)?;
        let (chain_device, chain_signing, chain_wrapping, owner_public) = {
            let ChainChange::Create {
                root,
                device,
                signing,
                wrapping,
            } = &chain.change
            else {
                return Err(StoreError::InvalidEpoch);
            };
            if chain.signer != *root || !chain.verifies() || !chain.parents.is_empty() {
                return Err(StoreError::InvalidEpoch);
            }
            if !valid_hex_pub(root) || !valid_hex_pub(signing) || !valid_hex_pub(wrapping) {
                return Err(StoreError::InvalidEpoch);
            }
            (
                Some(*device),
                Some(signing.to_ascii_lowercase()),
                Some(wrapping.to_ascii_lowercase()),
                Some(root.to_ascii_lowercase()),
            )
        };
        transaction.execute(
            "INSERT INTO vaults (vault_id, sequence, recovery_public, owner_signing_public) VALUES (?1, 0, ?2, ?3)",
            params![
                vault.to_string(),
                recovery_public.map(str::to_ascii_lowercase),
                owner_public
            ],
        )?;
        if let Some(offered) = passphrase {
            let added = transaction.execute(
                "INSERT INTO passphrase_boxes (shown_sha256, vault_id, sealed) VALUES (?1, ?2, ?3)
                 ON CONFLICT (shown_sha256) DO NOTHING",
                params![digest(&offered.shown), vault.to_string(), offered.sealed],
            )?;
            if added == 0 {
                // It would open another vault here. Nothing is claimed and
                // the setup code stays valid.
                return Err(StoreError::PassphraseTaken);
            }
        }
        let (device, token) = insert_device_with_id(
            &transaction,
            vault,
            chain_device.expect("genesis names the first device"),
            name,
            &NewDevice::durable(self.now()),
            chain_signing.as_deref(),
            chain_wrapping.as_deref(),
        )?;
        {
            let op = chain;
            transaction.execute(
                "INSERT INTO chain_ops (vault_id, op_id, body, inserted) VALUES (?1, ?2, ?3, 0)",
                params![
                    vault.to_string(),
                    op.id(),
                    serde_json::to_string(op).map_err(|_| StoreError::InvalidEpoch)?
                ],
            )?;
        }
        transaction.execute("DELETE FROM setup_codes WHERE code_sha256 = ?1", [&hash])?;
        transaction.commit()?;
        let _ = fs::remove_file(self.root.join(SETUP_FILE));
        Ok((vault, device, token))
    }

    /// This server's salt for passphrases, made at the first request.
    pub fn recovery_salt(&self) -> Result<Vec<u8>> {
        let mut fresh = [0u8; 32];
        getrandom::fill(&mut fresh).map_err(random_error)?;
        let database = self.database();
        database.execute(
            "INSERT INTO recovery_salt (one, salt) VALUES (1, ?1) ON CONFLICT (one) DO NOTHING",
            params![fresh.as_slice()],
        )?;
        Ok(database.query_row("SELECT salt FROM recovery_salt", [], |row| row.get(0))?)
    }

    /// The box of the vault whose passphrase gives `shown`. The box stays
    /// sealed; without the words in it, no device is admitted.
    pub fn passphrase_box(&self, shown: &str) -> Result<Vec<u8>> {
        self.database()
            .query_row(
                "SELECT sealed FROM passphrase_boxes WHERE shown_sha256 = ?1",
                [digest(shown)],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(StoreError::NotFound)
    }

    /// Re-admits a fresh device to the vault whose recovery kit it proves
    /// it holds: `recovery_public` names the vault, and the owner-signed
    /// `Add` op is the proof — only the kit derives the owner key that
    /// signed it. A wrong passphrase derives a different recovery public
    /// and owner key, so no vault matches and nothing is admitted. The
    /// `Add` carries no parents (the recovering device has not fetched
    /// the chain yet); root-signed ops count in replay regardless, and a
    /// device with a `Remove` anywhere in the chain stays removed.
    pub fn recover_vault(
        &self,
        name: &str,
        recovery_public: &str,
        chain: &ChainOp,
    ) -> Result<(VaultId, DeviceId, String)> {
        if !valid_hex_pub(recovery_public) {
            return Err(StoreError::InvalidEpoch);
        }
        if !chain.verifies() {
            return Err(StoreError::InvalidEpoch);
        }
        let ChainChange::Add {
            device,
            signing,
            wrapping,
        } = &chain.change
        else {
            return Err(StoreError::InvalidEpoch);
        };
        if !valid_hex_pub(signing) || !valid_hex_pub(wrapping) {
            return Err(StoreError::InvalidEpoch);
        }
        let mut database = self.database();
        let transaction = database.transaction()?;
        let mut statement = transaction.prepare(
            "SELECT vault_id, owner_signing_public FROM vaults WHERE recovery_public = ?1",
        )?;
        let rows = statement.query_map(params![recovery_public.to_ascii_lowercase()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })?;
        let mut found: Vec<(String, Option<String>)> = Vec::new();
        for row in rows {
            found.push(row?);
        }
        drop(statement);
        if found.len() != 1 {
            // No vault knows this kit (wrong words or passphrase), or the
            // kit claims more than one vault here: refuse either way.
            return Err(StoreError::NotFound);
        }
        let (vault_text, owner) = found.pop().expect("one vault matched");
        let Some(owner) = owner else {
            return Err(StoreError::InvalidEpoch);
        };
        if chain.signer != owner {
            return Err(StoreError::InvalidEpoch);
        }
        let vault: VaultId = vault_text.parse().map_err(|_| StoreError::InvalidEpoch)?;
        for parent in &chain.parents {
            let known: Option<i64> = transaction
                .query_row(
                    "SELECT 1 FROM chain_ops WHERE vault_id = ?1 AND op_id = ?2",
                    params![vault.to_string(), parent],
                    |row| row.get(0),
                )
                .optional()?;
            if known.is_none() {
                return Err(StoreError::InvalidEpoch);
            }
        }
        let duplicate: Option<i64> = transaction
            .query_row(
                "SELECT 1 FROM devices WHERE vault_id = ?1 AND device_id = ?2",
                params![vault.to_string(), device.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        if duplicate.is_some() {
            return Err(StoreError::InvalidEpoch);
        }
        let (device, token) = insert_device_with_id(
            &transaction,
            vault,
            *device,
            name,
            &NewDevice::durable(self.now()),
            Some(&signing.to_ascii_lowercase()),
            Some(&wrapping.to_ascii_lowercase()),
        )?;
        let count: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM chain_ops WHERE vault_id = ?1",
            params![vault.to_string()],
            |row| row.get(0),
        )?;
        transaction.execute(
            "INSERT INTO chain_ops (vault_id, op_id, body, inserted) VALUES (?1, ?2, ?3, ?4)",
            params![
                vault.to_string(),
                chain.id(),
                serde_json::to_string(chain).map_err(|_| StoreError::InvalidEpoch)?,
                count + 1
            ],
        )?;
        transaction.commit()?;
        Ok((vault, device, token))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn revoke_device(&self, device: DeviceId) -> Result<()> {
        let changed = self.database().execute(
            "UPDATE devices SET revoked = 1, ended_at = COALESCE(ended_at, ?2) WHERE device_id = ?1",
            params![device.to_string(), to_sql(self.now())],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// Revokes a device only if it belongs to `vault`.
    pub fn revoke_device_in_vault(&self, vault: VaultId, device: DeviceId) -> Result<()> {
        let changed = self.database().execute(
            "UPDATE devices SET revoked = 1, ended_at = COALESCE(ended_at, ?3)
             WHERE device_id = ?1 AND vault_id = ?2",
            params![device.to_string(), vault.to_string(), to_sql(self.now())],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// Registers the device's X25519 wrapping public key, verified
    /// against the device's own signing signature over the
    /// registration (docs 4.9). Unsigned registrations are refused:
    /// every vault has a chain, and every member device has a pinned
    /// signing key. The public key is not a secret.
    pub fn set_wrapping_public(
        &self,
        vault: VaultId,
        device: DeviceId,
        public: &str,
        signature_b64: &str,
    ) -> Result<()> {
        if public.len() != 64 || !public.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(StoreError::InvalidEpoch);
        }
        if signature_b64.trim().is_empty() {
            return Err(StoreError::InvalidEpoch);
        }
        {
            let database = self.database();
            let signing: Option<Option<String>> = database
                .query_row(
                    "SELECT signing_public FROM devices WHERE vault_id = ?1 AND device_id = ?2",
                    params![vault.to_string(), device.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(Some(signing)) = signing else {
                return Err(StoreError::InvalidEpoch);
            };
            let payload = chain::wrapping_payload(vault, device, public);
            if !chain::verify_ed25519_hex(&signing, &payload, signature_b64) {
                return Err(StoreError::InvalidEpoch);
            }
        }
        let changed = self.database().execute(
            "UPDATE devices SET wrapping_public = ?1
             WHERE vault_id = ?2 AND device_id = ?3 AND revoked = 0",
            params![
                public.to_ascii_lowercase(),
                vault.to_string(),
                device.to_string()
            ],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// The wrapping public key of an active device, for a later rotation.
    pub fn wrapping_public(&self, vault: VaultId, device: DeviceId) -> Result<Option<String>> {
        let found = self
            .database()
            .query_row(
                "SELECT wrapping_public FROM devices
                 WHERE vault_id = ?1 AND device_id = ?2 AND revoked = 0",
                params![vault.to_string(), device.to_string()],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?;
        Ok(found.flatten())
    }

    /// The active devices and their registered wrapping public keys, for a
    /// rotation. A device without one has `public: None`.
    pub fn wrapping_keys(&self, vault: VaultId) -> Result<WrappingKeys> {
        let database = self.database();
        let mut statement = database.prepare(&format!(
            "SELECT device_id, wrapping_public, signing_public FROM devices
             WHERE vault_id = ?1 AND {} ORDER BY device_id",
            ACTIVE.replace("?now", "?2")
        ))?;
        let rows = statement.query_map(params![vault.to_string(), to_sql(self.now())], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?;
        let mut devices = Vec::new();
        for row in rows {
            let (device, public, signing) = row?;
            let Ok(device) = device.parse() else { continue };
            devices.push(DeviceWrapping {
                device,
                public,
                signing,
            });
        }
        Ok(WrappingKeys { devices })
    }

    /// The device list for Settings → Sync, without tokens. Removed devices
    /// are not listed; a session past its lease is listed as `expired`.
    pub fn devices(&self, vault: VaultId) -> Result<Vec<DeviceInfo>> {
        let now = self.now();
        let database = self.database();
        let mut statement = database.prepare(
            "SELECT device_id, name, revoked, kind, read_only, expires_at, created_at, ended_at
             FROM devices WHERE vault_id = ?1 AND revoked = 0 ORDER BY name, device_id",
        )?;
        let rows = statement.query_map([vault.to_string()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, Option<i64>>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, Option<i64>>(7)?,
            ))
        })?;
        let mut devices = Vec::new();
        for row in rows {
            let (device, name, revoked, kind, read_only, expires_at, created_at, ended_at) = row?;
            let Ok(device) = device.parse() else {
                continue;
            };
            let expires_at = expires_at.map(from_sql);
            let expired = expires_at.is_some_and(|at| at <= now);
            devices.push(DeviceInfo {
                device,
                name,
                revoked: revoked != 0,
                kind: DeviceKind::from_sql(&kind),
                read_only: read_only != 0,
                expires_at,
                created_at: from_sql(created_at),
                ended_at: ended_at
                    .map(from_sql)
                    .or(if expired { expires_at } else { None }),
                state: if revoked != 0 {
                    "removed"
                } else if expired {
                    "expired"
                } else {
                    "active"
                },
            });
        }
        Ok(devices)
    }

    /// Creates the one active pairing slot for a vault.
    pub fn create_pairing(
        &self,
        vault: VaultId,
        device: DeviceId,
        ttl_seconds: u64,
    ) -> Result<PairingSlot> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        let at = self.now() as i64;
        transaction.execute(
            "UPDATE pairings SET state = 'expired'
             WHERE state IN ('open', 'approved') AND expires_at <= ?1",
            [at],
        )?;
        let active: Option<i64> = transaction
            .query_row(
                "SELECT 1 FROM pairings
                 WHERE vault_id = ?1 AND state = 'open'",
                [vault.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        if active.is_some() {
            return Err(StoreError::Conflict);
        }
        let slot = random_hex(16)?;
        let expires_at = at.saturating_add(ttl_seconds as i64);
        transaction.execute(
            "INSERT INTO pairings (slot, vault_id, created_by, created_at, expires_at, state)
             VALUES (?1, ?2, ?3, ?4, ?5, 'open')",
            params![slot, vault.to_string(), device.to_string(), at, expires_at],
        )?;
        transaction.commit()?;
        Ok(PairingSlot {
            slot,
            vault,
            expires_at: expires_at as u64,
        })
    }

    fn pairing(&self, slot: &str) -> Result<PairingSlot> {
        self.pairing_slot(slot)
    }

    /// The one open slot, for a joiner that has only the bare server
    /// address. No slot, or more than one, is not enough to choose.
    pub fn single_pairing(&self) -> Result<Option<PairingSlot>> {
        let database = self.database();
        let at = self.now() as i64;
        database.execute(
            "UPDATE pairings SET state = 'expired'
             WHERE state IN ('open', 'approved') AND expires_at <= ?1",
            [at],
        )?;
        let mut statement = database.prepare(
            "SELECT slot, vault_id, expires_at FROM pairings
             WHERE state = 'open' ORDER BY created_at, slot",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?;
        let found = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        if found.len() > 1 {
            return Err(StoreError::Conflict);
        }
        let Some((slot, vault, expires_at)) = found.into_iter().next() else {
            return Ok(None);
        };
        Ok(Some(PairingSlot {
            slot,
            vault: vault.parse().map_err(|_| StoreError::NotFound)?,
            expires_at: expires_at as u64,
        }))
    }

    /// The public slot lookup used by the HTTP handlers. It checks the TTL.
    pub fn pairing_slot(&self, slot: &str) -> Result<PairingSlot> {
        let database = self.database();
        let row: Option<(String, i64, String)> = database
            .query_row(
                "SELECT vault_id, expires_at, state FROM pairings WHERE slot = ?1",
                [slot],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((vault, expires_at, state)) = row else {
            return Err(StoreError::NotFound);
        };
        if state != "open" && state != "approved" {
            return Err(StoreError::Gone);
        }
        if expires_at <= self.now() as i64 {
            database.execute(
                "UPDATE pairings SET state = 'expired' WHERE slot = ?1",
                [slot],
            )?;
            return Err(StoreError::Gone);
        }
        Ok(PairingSlot {
            slot: slot.to_owned(),
            vault: vault.parse().map_err(|_| StoreError::NotFound)?,
            expires_at: expires_at as u64,
        })
    }

    /// Appends one opaque PAKE frame. `sender` is `"new"` or `"member"`;
    /// the server never parses `body`.
    ///
    /// The first unauthenticated frame binds the joiner side to a secret;
    /// the caller must return that secret to the joiner and require it on
    /// every later joiner request. Later joiner frames without it get the
    /// same `NotFound` as an unknown slot and change nothing.
    pub fn append_pairing_message(
        &self,
        slot: &str,
        sender: &str,
        body: &[u8],
        max_body: usize,
        max_messages: usize,
        joiner_secret: Option<&str>,
    ) -> Result<(u64, Option<String>)> {
        if sender != "new" && sender != "member" {
            return Err(StoreError::NotFound);
        }
        if body.len() > max_body {
            return Err(StoreError::TooMany);
        }
        self.pairing(slot)?;
        let mut database = self.database();
        let transaction = database.transaction()?;
        let row: Option<(Option<String>, i64)> = transaction
            .query_row(
                "SELECT joiner_secret_sha256, new_messages FROM pairings WHERE slot = ?1",
                [slot],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((stored_secret, new_messages)) = row else {
            return Err(StoreError::NotFound);
        };
        let returned = if sender == "new" {
            match stored_secret {
                Some(hash) => {
                    if joiner_secret.map(digest).as_deref() != Some(hash.as_str()) {
                        return Err(StoreError::NotFound);
                    }
                    None
                }
                None => {
                    // Bind atomically: two first posters race on this update.
                    let secret = random_hex(32)?;
                    let changed = transaction.execute(
                        "UPDATE pairings SET joiner_secret_sha256 = ?1
                         WHERE slot = ?2 AND joiner_secret_sha256 IS NULL",
                        params![digest(&secret), slot],
                    )?;
                    if changed == 0 {
                        return Err(StoreError::NotFound);
                    }
                    Some(secret)
                }
            }
        } else {
            None
        };
        if sender == "new" && new_messages >= MAX_NEW_FRAMES {
            // A replayed or second PAKE frame ends the slot. A different
            // unauthenticated poster never reaches this point: it fails the
            // secret check above and consumes nothing.
            transaction.execute(
                "UPDATE pairings SET state = 'cancelled' WHERE slot = ?1",
                [slot],
            )?;
            transaction.execute("DELETE FROM pairing_messages WHERE slot = ?1", [slot])?;
            transaction.commit()?;
            return Err(StoreError::Gone);
        }
        let count: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM pairing_messages WHERE slot = ?1",
            [slot],
            |row| row.get(0),
        )?;
        if count as usize >= max_messages {
            return Err(StoreError::TooMany);
        }
        let max_seq: i64 = transaction.query_row(
            "SELECT COALESCE(MAX(seq), 0) FROM pairing_messages WHERE slot = ?1",
            [slot],
            |row| row.get(0),
        )?;
        let seq: i64 = max_seq.checked_add(1).ok_or(StoreError::TooMany)?;
        transaction.execute(
            "INSERT INTO pairing_messages (slot, seq, sender, body) VALUES (?1, ?2, ?3, ?4)",
            params![slot, seq, sender, body],
        )?;
        if sender == "new" {
            transaction.execute(
                "UPDATE pairings
                 SET new_started = 1, new_messages = new_messages + 1
                 WHERE slot = ?1",
                [slot],
            )?;
        }
        transaction.commit()?;
        Ok((seq as u64, returned))
    }

    /// Frames from the other side after `after`. A member sees new-device
    /// frames; the new device sees member frames. The new device must
    /// present the secret bound by its first frame.
    pub fn pairing_messages(
        &self,
        slot: &str,
        viewer: &str,
        after: u64,
        joiner_secret: Option<&str>,
    ) -> Result<Vec<PairingFrame>> {
        self.pairing(slot)?;
        if viewer == "new" {
            self.verify_joiner(slot, joiner_secret)?;
        }
        let other = if viewer == "member" { "new" } else { "member" };
        let database = self.database();
        let mut statement = database.prepare(
            "SELECT seq, sender, body FROM pairing_messages
             WHERE slot = ?1 AND sender = ?2 AND seq > ?3 ORDER BY seq",
        )?;
        let rows = statement.query_map(params![slot, other, to_sql(after)], |row| {
            Ok(PairingFrame {
                seq: from_sql(row.get::<_, i64>(0)?),
                sender: row.get(1)?,
                body: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    fn verify_joiner(&self, slot: &str, joiner_secret: Option<&str>) -> Result<()> {
        let stored: Option<Option<String>> = self
            .database()
            .query_row(
                "SELECT joiner_secret_sha256 FROM pairings WHERE slot = ?1",
                [slot],
                |row| row.get(0),
            )
            .optional()?;
        let Some(Some(hash)) = stored else {
            return Err(StoreError::NotFound);
        };
        let Some(secret) = joiner_secret else {
            return Err(StoreError::NotFound);
        };
        if digest(secret) != hash {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// Creates the device and token only after the member approved, bound
    /// to the slot and the new device's public key.
    pub fn approve_pairing(
        &self,
        slot: &str,
        vault: VaultId,
        name: &str,
        device_public: &str,
        approval: &Approval,
    ) -> Result<(DeviceId, String, Option<u64>)> {
        let now = self.now();
        let new_device = match approval.lease_seconds {
            None if approval.read_only => return Err(StoreError::InvalidKind),
            None => NewDevice::durable(now),
            Some(lease) if lease == 0 || lease > MAX_SESSION_SECONDS => {
                return Err(StoreError::InvalidLease);
            }
            Some(lease) => NewDevice {
                kind: DeviceKind::WebSession,
                read_only: approval.read_only,
                expires_at: Some(now + lease),
                created_at: now,
            },
        };
        if approval.wraps.len() > MAX_WRAPS {
            return Err(StoreError::InvalidWraps);
        }
        for (_, sealed) in &approval.wraps {
            if sealed.len() > MAX_SEALED_CHARS {
                return Err(StoreError::InvalidWraps);
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(sealed)
                .map_err(|_| StoreError::InvalidWraps)?;
            if bytes.is_empty() || bytes.len() > 8 << 10 {
                return Err(StoreError::InvalidWraps);
            }
        }
        self.pairing(slot)?;
        let mut database = self.database();
        let transaction = database.transaction()?;
        let row: Option<(String, String, i64)> = transaction
            .query_row(
                "SELECT vault_id, state, new_started FROM pairings WHERE slot = ?1",
                [slot],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((stored_vault, state, new_started)) = row else {
            return Err(StoreError::NotFound);
        };
        if stored_vault != vault.to_string() || state != "open" || new_started == 0 {
            return Err(StoreError::Gone);
        }
        let new_messages: i64 = transaction.query_row(
            "SELECT new_messages FROM pairings WHERE slot = ?1",
            [slot],
            |row| row.get(0),
        )?;
        if new_messages < 2 {
            return Err(StoreError::Gone);
        }
        // Every stored canonical epoch (the root is never stored) needs exactly one wrap, so a device
        // approved after a rotation can read the current epoch.
        let canonical: std::collections::BTreeSet<String> = {
            let mut statement = transaction
                .prepare("SELECT epoch FROM epochs WHERE vault_id = ?1 AND canonical = 1")?;
            let rows = statement.query_map([vault.to_string()], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let offered: std::collections::BTreeSet<String> = approval
            .wraps
            .iter()
            .map(|(epoch, _)| epoch.to_string())
            .collect();
        if offered.len() != approval.wraps.len() || offered != canonical {
            return Err(StoreError::InvalidWraps);
        }
        // Every vault has a chain: a durable approval must carry the
        // member's signed Add op for exactly this device and wrapping
        // key; the op is verified before minting. Web sessions are
        // not members and carry no op.
        let chain_device = if approval.lease_seconds.is_none() {
            let Some(op) = &approval.chain_add else {
                return Err(StoreError::InvalidWraps);
            };
            let ChainChange::Add {
                device: added,
                signing,
                wrapping,
            } = &op.change
            else {
                return Err(StoreError::InvalidWraps);
            };
            if *wrapping != device_public.to_ascii_lowercase()
                || !valid_hex_pub(signing)
                || !op.verifies()
            {
                return Err(StoreError::InvalidWraps);
            }
            // The signer must be the approving member (pinned signing key).
            let Some(approver) = approval.approver else {
                return Err(StoreError::InvalidWraps);
            };
            let approver_signing: Option<String> = transaction
                .query_row(
                    "SELECT signing_public FROM devices WHERE vault_id = ?1 AND device_id = ?2",
                    params![vault.to_string(), approver.to_string()],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            if approver_signing.as_deref() != Some(op.signer.as_str()) {
                return Err(StoreError::InvalidWraps);
            }
            // Parents must all be stored ops.
            for parent in &op.parents {
                let known: Option<i64> = transaction
                    .query_row(
                        "SELECT 1 FROM chain_ops WHERE vault_id = ?1 AND op_id = ?2",
                        params![vault.to_string(), parent],
                        |row| row.get(0),
                    )
                    .optional()?;
                if known.is_none() {
                    return Err(StoreError::InvalidWraps);
                }
            }
            Some(*added)
        } else {
            None
        };
        let (device, token) = match chain_device {
            Some(expected) => insert_device_with_id(
                &transaction,
                vault,
                expected,
                name,
                &new_device,
                approval.signing_public.as_deref(),
                Some(device_public),
            )?,
            None => insert_device_with_id(
                &transaction,
                vault,
                DeviceId::random().map_err(random_error)?,
                name,
                &new_device,
                approval.signing_public.as_deref(),
                Some(device_public),
            )?,
        };
        if let (Some(op), Some(_)) = (&approval.chain_add, chain_device) {
            transaction.execute(
                "INSERT INTO chain_ops (vault_id, op_id, body, inserted) VALUES (?1, ?2, ?3, 1)",
                params![
                    vault.to_string(),
                    op.id(),
                    serde_json::to_string(op).map_err(|_| StoreError::InvalidWraps)?
                ],
            )?;
        }
        for (epoch, sealed) in &approval.wraps {
            transaction.execute(
                "INSERT INTO epoch_wraps (vault_id, epoch, device_id, sealed, published) VALUES (?1, ?2, ?3, ?4, 0)",
                params![vault.to_string(), epoch.to_string(), device.to_string(), sealed],
            )?;
        }
        transaction.execute(
            "UPDATE pairings
             SET state = 'approved', approved_device = ?1, device_public = ?2, device_name = ?3
             WHERE slot = ?4",
            params![device.to_string(), device_public, name, slot],
        )?;
        transaction.execute(
            "UPDATE devices SET wrapping_public = ?1
             WHERE vault_id = ?2 AND device_id = ?3",
            params![
                device_public.to_ascii_lowercase(),
                vault.to_string(),
                device.to_string()
            ],
        )?;
        transaction.commit()?;
        Ok((device, token, new_device.expires_at))
    }

    /// Cancels a slot from either side. The messages are removed.
    pub fn cancel_pairing(&self, slot: &str, vault: VaultId) -> Result<()> {
        let database = self.database();
        let changed = database.execute(
            "UPDATE pairings SET state = 'cancelled'
             WHERE slot = ?1 AND vault_id = ?2 AND state IN ('open', 'approved')",
            params![slot, vault.to_string()],
        )?;
        if changed == 0 {
            return Err(StoreError::Gone);
        }
        database.execute("DELETE FROM pairing_messages WHERE slot = ?1", [slot])?;
        Ok(())
    }

    /// Publishes a candidate epoch and its wrapped keys. Candidates for the
    /// same parent are ordered by epoch id; the lowest wins. A retry with the
    /// same id and wraps is idempotent. This store-level form has no rate
    /// limit; HTTP uses [`Store::publish_epoch_limited`].
    pub fn publish_epoch(
        &self,
        vault: VaultId,
        device: DeviceId,
        publish: &EpochPublish,
    ) -> Result<EpochPublishResult> {
        self.publish_epoch_inner(vault, device, publish, None)
    }

    /// The HTTP publish path: rejects a second rotation while the current
    /// canonical epoch is still in flight, and enforces a quiet interval
    /// between publishes. The error carries a suggested retry delay.
    pub fn publish_epoch_limited(
        &self,
        vault: VaultId,
        device: DeviceId,
        publish: &EpochPublish,
        min_interval: Duration,
    ) -> Result<EpochPublishResult> {
        self.publish_epoch_inner(vault, device, publish, Some(min_interval))
    }

    fn publish_epoch_inner(
        &self,
        vault: VaultId,
        device: DeviceId,
        publish: &EpochPublish,
        min_interval: Option<Duration>,
    ) -> Result<EpochPublishResult> {
        if publish.epoch.is_initial() {
            return Err(StoreError::InvalidEpoch);
        }
        if publish.wraps.len() > MAX_WRAPS {
            return Err(StoreError::InvalidEpoch);
        }
        let mut seen = std::collections::BTreeSet::new();
        for wrap in &publish.wraps {
            if wrap.sealed.len() > MAX_SEALED_CHARS {
                return Err(StoreError::InvalidEpoch);
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(&wrap.sealed)
                .map_err(|_| StoreError::InvalidEpoch)?;
            if bytes.is_empty() || bytes.len() > 8 << 10 || !seen.insert(wrap.device) {
                return Err(StoreError::InvalidEpoch);
            }
        }
        if let Some(recovery) = &publish.recovery {
            if recovery.len() > MAX_SEALED_CHARS {
                return Err(StoreError::InvalidEpoch);
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(recovery)
                .map_err(|_| StoreError::InvalidEpoch)?;
            if bytes.is_empty() || bytes.len() > 8 << 10 {
                return Err(StoreError::InvalidEpoch);
            }
        }
        // Every vault has a key chain (docs 4.9): verify the
        // publication signature and that the publisher is a member
        // with pinned keys. Unsigned epochs are refused.
        let mut database = self.database();
        let transaction = database.transaction()?;
        let chained_root: Option<String> = transaction
            .query_row(
                "SELECT owner_signing_public FROM vaults WHERE vault_id = ?1",
                [vault.to_string()],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        let Some(root) = &chained_root else {
            return Err(StoreError::InvalidEpoch);
        };
        if chain::check_publication(publish).is_some() {
            return Err(StoreError::InvalidEpoch);
        }
        let members = self.chain_members_in_tx(&transaction, vault, root)?;
        if !members
            .values()
            .any(|record| record.signing == publish.publisher)
        {
            return Err(StoreError::InvalidEpoch);
        }
        // Coverage: every ACTIVE member wrapped (revoked members need
        // a signed Remove, not a wrap); extra wraps may go only to
        // members or active web sessions (docs 4.9 addendum: a session
        // is not a member and cannot publish, but a rotation wrap for
        // its registered, signed wrapping key keeps web server mode
        // working across rotations). The publisher's signature covers
        // the full list, so the server cannot add recipients itself.
        {
            let member_ids: std::collections::BTreeSet<DeviceId> =
                members.keys().copied().collect();
            let wrapped_ids: std::collections::BTreeSet<DeviceId> =
                publish.wraps.iter().map(|wrap| wrap.device).collect();
            let active_ids: std::collections::BTreeSet<DeviceId> = {
                let mut statement = transaction.prepare(&format!(
                    "SELECT device_id FROM devices WHERE vault_id = ?1 AND kind = ?2 AND {}",
                    ACTIVE.replace("?now", "?3")
                ))?;
                let rows = statement.query_map(
                    params![
                        vault.to_string(),
                        DeviceKind::WebSession.as_sql(),
                        to_sql(self.now())
                    ],
                    |row| row.get::<_, String>(0),
                )?;
                rows.filter_map(|row| row.ok())
                    .filter_map(|text| text.parse().ok())
                    .collect()
            };
            let active_members: std::collections::BTreeSet<DeviceId> = {
                let mut statement = transaction.prepare(&format!(
                    "SELECT device_id FROM devices WHERE vault_id = ?1 AND {}",
                    ACTIVE.replace("?now", "?2")
                ))?;
                let rows = statement
                    .query_map(params![vault.to_string(), to_sql(self.now())], |row| {
                        row.get::<_, String>(0)
                    })?;
                rows.filter_map(|row| row.ok())
                    .filter_map(|text| text.parse::<DeviceId>().ok())
                    .filter(|id| member_ids.contains(id))
                    .collect()
            };
            if !active_members.is_subset(&wrapped_ids)
                || wrapped_ids
                    .iter()
                    .any(|id| !member_ids.contains(id) && !active_ids.contains(id))
            {
                return Err(StoreError::InvalidEpoch);
            }
        }
        let recovery_public: Option<String> = transaction
            .query_row(
                "SELECT recovery_public FROM vaults WHERE vault_id = ?1",
                [vault.to_string()],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        if recovery_public.is_some() && publish.recovery.is_none() {
            return Err(StoreError::InvalidEpoch);
        }
        if let Some(parent) = publish.parent {
            let known: Option<i64> = transaction
                .query_row(
                    "SELECT 1 FROM epochs WHERE vault_id = ?1 AND epoch = ?2 AND canonical = 1",
                    params![vault.to_string(), parent.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            if known.is_none() {
                return Err(StoreError::InvalidEpoch);
            }
        }
        let existing: Option<(Option<String>, i64)> = transaction
            .query_row(
                "SELECT parent, canonical FROM epochs WHERE vault_id = ?1 AND epoch = ?2",
                params![vault.to_string(), publish.epoch.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((parent, canonical)) = existing {
            if parent.as_deref() != publish.parent.map(|parent| parent.to_string()).as_deref() {
                return Err(StoreError::InvalidEpoch);
            }
            if canonical != 1 {
                // A lower epoch displaced this one; report the winner.
                let winner: Option<String> = transaction
                    .query_row(
                        "SELECT epoch FROM epochs
                         WHERE vault_id = ?1 AND canonical = 1
                           AND ((parent IS NULL AND ?2 IS NULL) OR parent = ?2)
                         ORDER BY epoch LIMIT 1",
                        params![vault.to_string(), parent],
                        |row| row.get(0),
                    )
                    .optional()?;
                let winner: KeyEpoch = winner
                    .ok_or(StoreError::InvalidEpoch)?
                    .parse()
                    .map_err(|_| StoreError::InvalidEpoch)?;
                transaction.commit()?;
                return Ok(EpochPublishResult::Lost { canonical: winner });
            }
            let stored_recovery: Option<String> = transaction
                .query_row(
                    "SELECT recovery FROM epochs WHERE vault_id = ?1 AND epoch = ?2",
                    params![vault.to_string(), publish.epoch.to_string()],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            if stored_recovery.as_deref() != publish.recovery.as_deref() {
                return Err(StoreError::InvalidEpoch);
            }
            let stored: Vec<(String, String)> = {
                let mut statement = transaction.prepare(
                    "SELECT device_id, sealed FROM epoch_wraps
                     WHERE vault_id = ?1 AND epoch = ?2 ORDER BY device_id",
                )?;
                let rows = statement.query_map(
                    params![vault.to_string(), publish.epoch.to_string()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            let mut expected: Vec<(String, String)> = publish
                .wraps
                .iter()
                .map(|wrap| (wrap.device.to_string(), wrap.sealed.clone()))
                .collect();
            expected.sort();
            if stored != expected {
                return Err(StoreError::InvalidEpoch);
            }
            transaction.commit()?;
            return Ok(EpochPublishResult::Accepted {
                epoch: publish.epoch,
            });
        }
        if let Some(interval) = min_interval
            && !interval.is_zero()
        {
            let canonical: Option<(String, i64)> = transaction
                .query_row(
                    "SELECT epoch, created_at FROM epochs
                         WHERE vault_id = ?1 AND canonical = 1
                         ORDER BY epoch LIMIT 1",
                    [vault.to_string()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            if let Some((current, created_at)) = canonical {
                let elapsed = self.now().saturating_sub(created_at as u64);
                let seconds = interval.as_secs();
                if elapsed < seconds {
                    return Err(StoreError::RateLimited((seconds - elapsed).max(1)));
                }
                let versions: i64 = transaction.query_row(
                    "SELECT COUNT(*) FROM versions
                         WHERE vault_id = ?1 AND json_extract(body, '$.key_epoch') = ?2",
                    params![vault.to_string(), current],
                    |row| row.get(0),
                )?;
                if versions == 0 {
                    // Published but no head has moved yet: the rotation
                    // is in flight, so a second one would race it.
                    return Err(StoreError::RateLimited(seconds.max(1)));
                }
                let old_heads: i64 = transaction.query_row(
                    "SELECT COUNT(*) FROM heads h
                         JOIN versions v ON v.vault_id = h.vault_id AND v.seq = h.seq
                         WHERE h.vault_id = ?1
                           AND json_extract(v.body, '$.key_epoch') != ?2",
                    params![vault.to_string(), current],
                    |row| row.get(0),
                )?;
                if old_heads > 0 {
                    return Err(StoreError::RateLimited(seconds.max(1)));
                }
            }
        }
        let winner: Option<String> = transaction
            .query_row(
                "SELECT epoch FROM epochs
                 WHERE vault_id = ?1 AND canonical = 1
                   AND ((parent IS NULL AND ?2 IS NULL) OR parent = ?2)
                 ORDER BY epoch LIMIT 1",
                params![
                    vault.to_string(),
                    publish.parent.map(|parent| parent.to_string())
                ],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(winner) = winner {
            let winner: KeyEpoch = winner.parse().map_err(|_| StoreError::InvalidEpoch)?;
            if publish.epoch > winner {
                transaction.commit()?;
                return Ok(EpochPublishResult::Lost { canonical: winner });
            }
            let versions: i64 = transaction.query_row(
                "SELECT COUNT(*) FROM versions WHERE vault_id = ?1 AND json_extract(body, '$.key_epoch') = ?2",
                params![vault.to_string(), winner.to_string()],
                |row| row.get(0),
            )?;
            if versions > 0 {
                // The winner is already in use, so it stays canonical.
                transaction.commit()?;
                return Ok(EpochPublishResult::Lost { canonical: winner });
            }
            transaction.execute(
                "UPDATE epochs SET canonical = 0 WHERE vault_id = ?1 AND epoch = ?2",
                params![vault.to_string(), winner.to_string()],
            )?;
        }
        transaction.execute(
            "INSERT INTO epochs (vault_id, epoch, parent, created_by, canonical, created_at, recovery, publisher, signature, wraps_digest)
             VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9)",
            params![
                vault.to_string(),
                publish.epoch.to_string(),
                publish.parent.map(|parent| parent.to_string()),
                device.to_string(),
                to_sql(self.now()),
                publish.recovery,
                publish.publisher,
                publish.signature,
                publish.wraps_digest,
            ],
        )?;
        for wrap in &publish.wraps {
            transaction.execute(
                "INSERT INTO epoch_wraps (vault_id, epoch, device_id, sealed, published)
                 VALUES (?1, ?2, ?3, ?4, 1)",
                params![
                    vault.to_string(),
                    publish.epoch.to_string(),
                    wrap.device.to_string(),
                    wrap.sealed
                ],
            )?;
        }
        transaction.commit()?;
        Ok(EpochPublishResult::Accepted {
            epoch: publish.epoch,
        })
    }

    /// Canonical epochs visible to a device, with every device wrap
    /// and the publication signature (docs 4.9). `wrapped` keeps this
    /// device's own wrap for callers that only need theirs.
    pub fn epochs_for(&self, vault: VaultId, device: DeviceId) -> Result<Epochs> {
        let database = self.database();
        let (recovery_public, owner_signing_public): (Option<String>, Option<String>) = database
            .query_row(
                "SELECT recovery_public, owner_signing_public FROM vaults WHERE vault_id = ?1",
                [vault.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .unwrap_or((None, None));
        let mut statement = database.prepare(
            "SELECT e.epoch, e.parent, e.recovery, e.publisher, e.signature, e.wraps_digest
             FROM epochs e
             WHERE e.vault_id = ?1 AND e.canonical = 1
             ORDER BY e.created_at, e.epoch",
        )?;
        let rows = statement.query_map([vault.to_string()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })?;
        let mut metas = Vec::new();
        for row in rows {
            metas.push(row?);
        }
        drop(statement);
        let mut epochs = Vec::new();
        for (epoch_text, parent_text, recovery, publisher, signature, wraps_digest) in metas {
            let epoch: KeyEpoch = epoch_text.parse().map_err(|_| StoreError::InvalidEpoch)?;
            let mut wrap_statement = database.prepare(
                "SELECT device_id, sealed, published FROM epoch_wraps
                 WHERE vault_id = ?1 AND epoch = ?2 ORDER BY device_id",
            )?;
            let wrap_rows =
                wrap_statement.query_map(params![vault.to_string(), epoch.to_string()], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })?;
            let mut wraps = Vec::new();
            let mut wrapped: Option<String> = None;
            for row in wrap_rows {
                let (device_text, sealed, published) = row?;
                let wrap_device: DeviceId =
                    device_text.parse().map_err(|_| StoreError::InvalidEpoch)?;
                if published != 0 {
                    wraps.push(WrappedKey {
                        device: wrap_device,
                        sealed: sealed.clone(),
                    });
                }
                if wrap_device == device {
                    wrapped = Some(sealed);
                }
            }
            drop(wrap_statement);
            epochs.push(EpochInfo {
                epoch,
                parent: parent_text
                    .map(|parent| parent.parse().map_err(|_| StoreError::InvalidEpoch))
                    .transpose()?,
                wraps,
                wrapped,
                recovery,
                publisher,
                signature,
                wraps_digest,
            });
        }
        let rotation_due = rotation_due(&database, vault, self.now())?;
        Ok(Epochs {
            epochs,
            recovery_public,
            owner_signing_public,
            rotation_due,
        })
    }

    /// The stored chain ops in insertion order, plus the owner public.
    pub fn chain_ops(&self, vault: VaultId) -> Result<(Vec<ChainOp>, Option<String>)> {
        let database = self.database();
        let owner: Option<String> = database
            .query_row(
                "SELECT owner_signing_public FROM vaults WHERE vault_id = ?1",
                [vault.to_string()],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        let mut statement = database
            .prepare("SELECT body FROM chain_ops WHERE vault_id = ?1 ORDER BY inserted, op_id")?;
        let rows = statement.query_map([vault.to_string()], |row| row.get::<_, String>(0))?;
        let mut ops = Vec::new();
        for row in rows {
            let body = row?;
            let op: ChainOp = serde_json::from_str(&body).map_err(|_| StoreError::InvalidEpoch)?;
            ops.push(op);
        }
        Ok((ops, owner))
    }

    /// Stores the highest checkpoint per signer. The server repeats the
    /// client's signature and membership checks as defence in depth, but
    /// they are not the security boundary: the client verifies again.
    pub fn publish_checkpoint(&self, vault: VaultId, checkpoint: &Checkpoint) -> Result<()> {
        if checkpoint.vault != vault || !checkpoint.verifies() {
            return Err(StoreError::InvalidEpoch);
        }
        let (ops, owner) = self.chain_ops(vault)?;
        let Some(root) = owner else {
            return Err(StoreError::InvalidEpoch);
        };
        let members = chain::replay_members(&root, &ops).map_err(|_| StoreError::InvalidEpoch)?;
        if !members
            .values()
            .any(|record| record.signing == checkpoint.signer)
        {
            return Err(StoreError::InvalidEpoch);
        }
        let database = self.database();
        database.execute(
            "INSERT INTO checkpoints (vault_id, signer, sequence, body) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(vault_id, signer) DO UPDATE SET
                 sequence = excluded.sequence, body = excluded.body
             WHERE excluded.sequence > checkpoints.sequence",
            params![
                vault.to_string(),
                checkpoint.signer.clone(),
                to_sql(checkpoint.sequence),
                serde_json::to_string(checkpoint).map_err(|_| StoreError::InvalidEpoch)?,
            ],
        )?;
        Ok(())
    }

    /// The latest checkpoint from every signer, for `GET /checkpoints`.
    pub fn checkpoints(&self, vault: VaultId) -> Result<Vec<Checkpoint>> {
        let database = self.database();
        let mut statement =
            database.prepare("SELECT body FROM checkpoints WHERE vault_id = ?1 ORDER BY signer")?;
        let rows = statement.query_map([vault.to_string()], |row| row.get::<_, String>(0))?;
        let mut checkpoints = Vec::new();
        for row in rows {
            let body = row?;
            let checkpoint: Checkpoint =
                serde_json::from_str(&body).map_err(|_| StoreError::InvalidEpoch)?;
            checkpoints.push(checkpoint);
        }
        Ok(checkpoints)
    }

    /// Appends one chain op after verifying it against the stored
    /// replay: signatures, genesis, parents, and that the op counts
    /// (its signer is the root or a member in its causal past).
    /// Publishes one shared pending-conflict record (sealed). Idempotent
    /// for the same pending head and both revisions; a newer pending head
    /// replaces an older record. The server stores it opaquely.
    pub fn publish_conflict(
        &self,
        vault: VaultId,
        device: DeviceId,
        publish: &ConflictPublish,
    ) -> Result<()> {
        let record = &publish.record;
        if record.file.to_string().is_empty()
            || record.shown_revision.is_empty()
            || record.other_revision.is_empty()
            || record.kind.is_empty()
            || publish.sealed.is_empty()
            || record.publisher != device
        {
            return Err(StoreError::InvalidKind);
        }
        // Bound sizes: a record is ids and ranges, never note bytes.
        if publish.sealed.len() > 1 << 20
            || record.path.len() > 1024
            || record.kind.len() > 64
            || record.ranges.len() > 1024
        {
            return Err(StoreError::InvalidKind);
        }
        let expected_digest = record.digest(vault);
        if publish.digest != expected_digest {
            return Err(StoreError::InvalidKind);
        }
        let mut database = self.database();
        let transaction = database.transaction()?;
        let existing: Option<(String, String, String, String)> = transaction.query_row(
            "SELECT pending_revision, shown_revision, other_revision, body FROM conflict_records WHERE vault_id = ?1 AND file_id = ?2",
            params![vault.to_string(), record.file.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).optional()?;
        if let Some((pending, shown, other, _body)) = existing {
            let same = pending == record.pending_revision.to_string()
                && shown == record.shown_revision
                && other == record.other_revision;
            if same {
                transaction.commit()?;
                return Ok(());
            }
            // A different pending head replaces the record only when the
            // file's current head is that pending head.
            let head: Option<String> = transaction
                .query_row(
                    "SELECT version_id FROM heads WHERE vault_id = ?1 AND file_id = ?2",
                    params![vault.to_string(), record.file.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            if head.as_deref() != Some(&record.pending_revision.to_string()) {
                transaction.commit()?;
                return Err(StoreError::Conflict);
            }
        } else {
            // First record for this file: it must name a version the
            // server holds (the shown head, normally), so a record cannot
            // be planted before either side exists.
            let known: Option<i64> = transaction
                .query_row(
                    "SELECT 1 FROM versions WHERE vault_id = ?1 AND version_id = ?2",
                    params![vault.to_string(), record.pending_revision.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            if known.is_none() {
                let known_other: Option<i64> = transaction
                    .query_row(
                        "SELECT 1 FROM versions WHERE vault_id = ?1 AND version_id = ?2",
                        params![vault.to_string(), record.other_revision.to_string()],
                        |row| row.get(0),
                    )
                    .optional()?;
                if known_other.is_none() {
                    transaction.commit()?;
                    return Err(StoreError::Conflict);
                }
            }
        }
        let body = serde_json::to_string(publish)
            .map_err(|e| StoreError::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, e)))?;
        transaction.execute(
            "INSERT INTO conflict_records (vault_id, file_id, pending_revision, shown_revision, other_revision, publisher, body) VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(vault_id, file_id) DO UPDATE SET pending_revision=excluded.pending_revision, shown_revision=excluded.shown_revision, other_revision=excluded.other_revision, publisher=excluded.publisher, body=excluded.body",
            params![vault.to_string(), record.file.to_string(), record.pending_revision.to_string(), record.shown_revision, record.other_revision, device.to_string(), body],
        )?;
        transaction.commit()?;
        Ok(())
    }

    /// Every shared pending-conflict record for the vault, with its seal.
    pub fn conflicts(&self, vault: VaultId) -> Result<Vec<ConflictPublish>> {
        let database = self.database();
        let mut statement = database
            .prepare("SELECT body FROM conflict_records WHERE vault_id = ?1 ORDER BY file_id")?;
        let rows = statement.query_map([vault.to_string()], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let body: String = row?;
            if let Ok(publish) = serde_json::from_str::<ConflictPublish>(&body) {
                out.push(publish);
            }
        }
        Ok(out)
    }

    /// Answers a shared record: deletes it only when its pending head
    /// still matches. A stale answer is a silent no-op.
    pub fn resolve_conflict(
        &self,
        vault: VaultId,
        file: FileId,
        pending_revision: VersionId,
    ) -> Result<()> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        transaction.execute(
            "DELETE FROM conflict_records WHERE vault_id = ?1 AND file_id = ?2 AND pending_revision = ?3",
            params![vault.to_string(), file.to_string(), pending_revision.to_string()],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn append_chain_op(&self, vault: VaultId, op: &ChainOp) -> Result<()> {
        if !op.verifies() {
            return Err(StoreError::InvalidEpoch);
        }
        let mut database = self.database();
        let transaction = database.transaction()?;
        let root: Option<String> = transaction
            .query_row(
                "SELECT owner_signing_public FROM vaults WHERE vault_id = ?1",
                [vault.to_string()],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        let Some(root) = root else {
            return Err(StoreError::InvalidEpoch);
        };
        let existing: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM chain_ops WHERE vault_id = ?1",
            [vault.to_string()],
            |row| row.get(0),
        )?;
        if existing == 0 {
            // Genesis: must be a root-signed Create naming the root.
            let ChainChange::Create { root: named, .. } = &op.change else {
                return Err(StoreError::InvalidEpoch);
            };
            if op.signer != root || *named != root || !op.parents.is_empty() {
                return Err(StoreError::InvalidEpoch);
            }
        } else {
            let members = self.chain_members_in_tx(&transaction, vault, &root)?;
            // The op must count against the stored members (or be root-signed).
            if op.signer != root && !members.values().any(|record| record.signing == op.signer) {
                return Err(StoreError::InvalidEpoch);
            }
        }
        for parent in &op.parents {
            let known: Option<i64> = transaction
                .query_row(
                    "SELECT 1 FROM chain_ops WHERE vault_id = ?1 AND op_id = ?2",
                    params![vault.to_string(), parent],
                    |row| row.get(0),
                )
                .optional()?;
            if known.is_none() {
                return Err(StoreError::InvalidEpoch);
            }
        }
        let count: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM chain_ops WHERE vault_id = ?1",
            [vault.to_string()],
            |row| row.get(0),
        )?;
        transaction.execute(
            "INSERT INTO chain_ops (vault_id, op_id, body, inserted) VALUES (?1, ?2, ?3, ?4)",
            params![
                vault.to_string(),
                op.id(),
                serde_json::to_string(op).map_err(|_| StoreError::InvalidEpoch)?,
                count + 1
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    /// Replays the vault's stored chain inside a transaction.
    fn chain_members_in_tx(
        &self,
        transaction: &Transaction<'_>,
        vault: VaultId,
        root: &str,
    ) -> Result<std::collections::BTreeMap<DeviceId, MemberKeys>> {
        let mut statement = transaction
            .prepare("SELECT body FROM chain_ops WHERE vault_id = ?1 ORDER BY inserted, op_id")?;
        let rows = statement.query_map([vault.to_string()], |row| row.get::<_, String>(0))?;
        let mut ops = Vec::new();
        for row in rows {
            let body = row?;
            let op: ChainOp = serde_json::from_str(&body).map_err(|_| StoreError::InvalidEpoch)?;
            ops.push(op);
        }
        drop(statement);
        chain::replay_members(root, &ops).map_err(|_| StoreError::InvalidEpoch)
    }

    /// Whether this active device has a wrapped key for an epoch.
    pub fn device_has_epoch(
        &self,
        vault: VaultId,
        device: DeviceId,
        epoch: KeyEpoch,
    ) -> Result<bool> {
        if epoch.is_initial() {
            return Ok(true);
        }
        let found: Option<i64> = self
            .database()
            .query_row(
                "SELECT 1 FROM epoch_wraps WHERE vault_id = ?1 AND epoch = ?2 AND device_id = ?3",
                params![vault.to_string(), epoch.to_string(), device.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        if found.is_some() {
            return Ok(true);
        }
        // A device the recovery-kit owner admitted directly (a
        // root-signed Create/Add in the chain, still a member) proves
        // the kit, which unwraps every epoch's recovery wrap — the
        // exact keys this check exists to gate. Let it read and write
        // blobs at any epoch; a removed device is not a member and
        // stays refused.
        let (ops, owner) = self.chain_ops(vault)?;
        let Some(owner) = owner else {
            return Ok(false);
        };
        let root_admitted = ops.iter().any(|op| {
            op.signer == owner
                && match &op.change {
                    ChainChange::Create { device: d, .. } | ChainChange::Add { device: d, .. } => {
                        *d == device
                    }
                    ChainChange::Remove { .. } => false,
                }
        });
        if !root_admitted {
            return Ok(false);
        }
        Ok(chain::replay_members(&owner, &ops).is_ok_and(|members| members.contains_key(&device)))
    }

    /// The device a token belongs to, if it may use `vault`.
    pub fn authenticate(&self, vault: VaultId, token: &str) -> Result<DeviceId> {
        self.authenticate_device(vault, token)
            .map(|authenticated| authenticated.device)
    }

    /// The device a token belongs to with its kind and lease. An unknown or
    /// revoked token is `NotFound`; a session past its lease is
    /// `SessionExpired`, and the first such answer records when it ended.
    pub fn authenticate_device(&self, vault: VaultId, token: &str) -> Result<Authenticated> {
        let now = self.now();
        let database = self.database();
        let row: Option<(String, String, i64, Option<i64>)> = database
            .query_row(
                "SELECT device_id, kind, read_only, expires_at FROM devices
                 WHERE token_sha256 = ?1 AND vault_id = ?2 AND revoked = 0",
                params![digest(token), vault.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        let Some((device_text, kind, read_only, expires_at)) = row else {
            return Err(StoreError::NotFound);
        };
        let device: DeviceId = device_text.parse().map_err(|_| StoreError::NotFound)?;
        let expires_at = expires_at.map(from_sql);
        if let Some(at) = expires_at
            && at <= now
        {
            database.execute(
                "UPDATE devices SET ended_at = ?1 WHERE device_id = ?2 AND ended_at IS NULL",
                params![to_sql(at), device_text],
            )?;
            return Err(StoreError::SessionExpired);
        }
        Ok(Authenticated {
            device,
            kind: DeviceKind::from_sql(&kind),
            read_only: read_only != 0,
            expires_at,
        })
    }

    pub fn sequence(&self, vault: VaultId) -> Result<u64> {
        sequence(&self.database(), vault)
    }

    pub fn heads(&self, vault: VaultId) -> Result<Heads> {
        self.heads_page(vault, 0, usize::MAX)
    }

    /// The heads with a sequence above `after`, at most `limit`, in sequence
    /// order; `more` tells whether others follow. `sequence` is the vault's
    /// sequence when the page was read.
    pub fn heads_page(&self, vault: VaultId, after: u64, limit: usize) -> Result<Heads> {
        let limit = limit.max(1);
        let mut database = self.database();
        let transaction = database.transaction()?;
        let sequence = sequence(&transaction, vault)?;
        let mut heads = query_versions(
            &transaction,
            "SELECT h.seq, h.created_seq, v.body FROM heads h
             JOIN versions v ON v.vault_id = h.vault_id AND v.seq = h.seq
             WHERE h.vault_id = ?1 AND h.seq > ?2 ORDER BY h.seq LIMIT ?3",
            params![
                vault.to_string(),
                to_sql(after),
                i64::try_from(limit.saturating_add(1)).unwrap_or(i64::MAX)
            ],
        )?;
        let more = heads.len() > limit;
        heads.truncate(limit);
        with_sources(&transaction, vault, &mut heads)?;
        transaction.commit()?;
        Ok(Heads {
            sequence,
            heads,
            more,
        })
    }

    /// Versions after `after`, at most `limit` (raised to finish a group).
    /// `checkpoint` is a version the client knows the server stored, with
    /// its sequence; when the history holds another one there, or ends
    /// before it or before `after`, the page is empty and marked `rewound`.
    pub fn changes(
        &self,
        vault: VaultId,
        after: u64,
        checkpoint: Option<(u64, VersionId)>,
        limit: usize,
    ) -> Result<Changes> {
        let limit = limit.clamp(1, MAX_PAGE);
        let mut database = self.database();
        let transaction = database.transaction()?;
        let sequence = sequence(&transaction, vault)?;
        let lost = match checkpoint {
            Some((seq, version)) => {
                let found: Option<String> = transaction
                    .query_row(
                        "SELECT version_id FROM versions WHERE vault_id = ?1 AND seq = ?2",
                        params![vault.to_string(), to_sql(seq)],
                        |row| row.get(0),
                    )
                    .optional()?;
                found != Some(version.to_string())
            }
            None => false,
        };
        if after > sequence || lost {
            transaction.commit()?;
            return Ok(Changes {
                versions: Vec::new(),
                sequence,
                more: false,
                rewound: true,
            });
        }
        let mut versions = query_versions(
            &transaction,
            "SELECT v.seq, h.created_seq, v.body FROM versions v
             JOIN heads h ON h.vault_id = v.vault_id AND h.file_id = v.file_id
             WHERE v.vault_id = ?1 AND v.seq > ?2 ORDER BY v.seq LIMIT ?3",
            params![vault.to_string(), to_sql(after), limit as i64],
        )?;
        // A group's versions have consecutive sequences: finish the last one.
        if let Some(group) = versions.last().and_then(|last| last.version.group) {
            let last = versions.last().map_or(after, |last| last.seq);
            let rest = query_versions(
                &transaction,
                "SELECT v.seq, h.created_seq, v.body FROM versions v
                 JOIN heads h ON h.vault_id = v.vault_id AND h.file_id = v.file_id
                 WHERE v.vault_id = ?1 AND v.seq > ?2 ORDER BY v.seq LIMIT ?3",
                params![
                    vault.to_string(),
                    to_sql(last),
                    pkm_sync::protocol::MAX_GROUP as i64
                ],
            )?;
            versions.extend(
                rest.into_iter()
                    .take_while(|next| next.version.group == Some(group)),
            );
        }
        with_sources(&transaction, vault, &mut versions)?;
        transaction.commit()?;
        let last = versions.last().map_or(after, |last| last.seq);
        Ok(Changes {
            more: last < sequence,
            versions,
            sequence,
            rewound: false,
        })
    }

    /// A file's whole retained history (T17), oldest first by sequence;
    /// the client reverses it for display. Every version the server kept
    /// is listed, heads and superseded alike: the absent side of a
    /// pending conflict lives here. An unknown file is `NotFound`.
    pub fn file_versions(&self, vault: VaultId, file: FileId) -> Result<Vec<Sequenced>> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        let exists: Option<i64> = transaction
            .query_row(
                "SELECT 1 FROM heads WHERE vault_id = ?1 AND file_id = ?2",
                params![vault.to_string(), file.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            transaction.commit()?;
            return Err(StoreError::NotFound);
        }
        let mut versions = query_versions(
            &transaction,
            "SELECT v.seq, h.created_seq, v.body FROM versions v
             JOIN heads h ON h.vault_id = v.vault_id AND h.file_id = v.file_id
             WHERE v.vault_id = ?1 AND v.file_id = ?2 ORDER BY v.seq",
            params![vault.to_string(), file.to_string()],
        )?;
        with_sources(&transaction, vault, &mut versions)?;
        transaction.commit()?;
        Ok(versions)
    }

    fn blob_path(&self, vault: VaultId, blob: BlobId) -> PathBuf {
        let name = blob.to_string();
        self.root
            .join("blobs")
            .join(vault.to_string())
            .join(&name[..2])
            .join(name)
    }

    /// Deletes blobs that no retained version references. Only blobs in
    /// epochs other than `current` are candidates, and only after `grace`.
    /// The complete retained set is read in the same transaction as the
    /// delete; a blob named by any version is never removed.
    pub fn collect_blobs(
        &self,
        vault: VaultId,
        current: KeyEpoch,
        grace: Duration,
    ) -> Result<GcReport> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        let canonical: Option<i64> = transaction
            .query_row(
                "SELECT canonical FROM epochs WHERE vault_id = ?1 AND epoch = ?2",
                params![vault.to_string(), current.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        if canonical != Some(1) {
            return Err(StoreError::InvalidEpoch);
        }
        let mut head_statement = transaction.prepare(
            "SELECT v.body FROM heads h
             JOIN versions v ON v.vault_id = h.vault_id AND v.seq = h.seq
             WHERE h.vault_id = ?1",
        )?;
        let head_bodies =
            head_statement.query_map([vault.to_string()], |row| row.get::<_, String>(0))?;
        for body in head_bodies {
            let version: Version = serde_json::from_str(&body?).map_err(|error| {
                StoreError::Io(io::Error::new(io::ErrorKind::InvalidData, error))
            })?;
            if version.key_epoch != current {
                return Err(StoreError::InvalidEpoch);
            }
        }
        drop(head_statement);

        let mut referenced = std::collections::BTreeSet::new();
        let mut version_statement =
            transaction.prepare("SELECT body FROM versions WHERE vault_id = ?1")?;
        let version_bodies =
            version_statement.query_map([vault.to_string()], |row| row.get::<_, String>(0))?;
        for body in version_bodies {
            let version: Version = serde_json::from_str(&body?).map_err(|error| {
                StoreError::Io(io::Error::new(io::ErrorKind::InvalidData, error))
            })?;
            if let Content::Chunks { blobs } = version.content {
                referenced.extend(blobs.into_iter().map(|blob| blob.to_string()));
            }
        }
        drop(version_statement);

        let cutoff = now().saturating_sub(grace.as_secs());
        let mut candidate_statement = transaction.prepare(
            "SELECT blob_id, size FROM blobs
             WHERE vault_id = ?1 AND key_epoch != ?2 AND created_at <= ?3
             ORDER BY blob_id",
        )?;
        let candidates = candidate_statement.query_map(
            params![vault.to_string(), current.to_string(), cutoff as i64],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )?;
        let mut selected = Vec::new();
        for candidate in candidates {
            let (blob, size) = candidate?;
            if !referenced.contains(&blob) {
                selected.push((blob, size));
            }
        }
        drop(candidate_statement);

        let mut bytes = 0u64;
        for (blob, size) in &selected {
            transaction.execute(
                "DELETE FROM blobs WHERE vault_id = ?1 AND blob_id = ?2",
                params![vault.to_string(), blob],
            )?;
            bytes += *size as u64;
        }
        transaction.commit()?;
        // The database row is gone first. A crash here leaves only an
        // unreferenced file, never a visible version with a missing blob.
        for (blob, _) in &selected {
            let id: BlobId = blob.parse().map_err(|_| StoreError::InvalidEpoch)?;
            match fs::remove_file(self.blob_path(vault, id)) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(StoreError::Io(error)),
            }
        }
        Ok(GcReport {
            epoch: current,
            deleted: selected.len(),
            bytes,
        })
    }

    /// Stores a legacy-epoch blob durably; storing it again is harmless.
    /// New code uses [`Store::put_blob_for`].
    pub fn put_blob(&self, vault: VaultId, blob: BlobId, bytes: &[u8]) -> Result<()> {
        self.put_blob_for(vault, None, blob, KeyEpoch::INITIAL, bytes)
    }

    /// Stores a blob under an epoch. A device may only upload into an epoch
    /// it holds a wrapped key for; `None` is for tests and legacy data.
    pub fn put_blob_for(
        &self,
        vault: VaultId,
        device: Option<DeviceId>,
        blob: BlobId,
        epoch: KeyEpoch,
        bytes: &[u8],
    ) -> Result<()> {
        if bytes.len() > MAX_BLOB || BlobId::of(bytes) != blob {
            return Err(StoreError::BadBlob);
        }
        if let Some(device) = device
            && !self.device_has_epoch(vault, device, epoch)?
        {
            return Err(StoreError::NotFound);
        }
        sequence(&self.database(), vault)?;
        let path = self.blob_path(vault, blob);
        let directory = path.parent().expect("blob paths have a folder");
        fs::create_dir_all(directory)?;
        // Two devices may send the same bytes at once, and the cleanup of old
        // blobs may take the file between the look and the row. So the row is
        // written only while the file is there and nothing else can remove it.
        for _ in 0..8 {
            if !path.exists() {
                store_file(directory, &path, bytes)?;
            }
            let database = self.database();
            if !path.exists() {
                continue;
            }
            // The file may be another upload's, moved there and not flushed
            // yet: the row must not outlive a power cut that the file does
            // not. Under the lock, so that no cleanup comes in between.
            #[cfg(unix)]
            File::open(directory)?.sync_all()?;
            database.execute(
                "INSERT INTO blobs (vault_id, blob_id, size, key_epoch, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
                params![
                    vault.to_string(),
                    blob.to_string(),
                    bytes.len() as i64,
                    epoch.to_string(),
                    now() as i64
                ],
            )?;
            let stored: String = database.query_row(
                "SELECT key_epoch FROM blobs WHERE vault_id = ?1 AND blob_id = ?2",
                params![vault.to_string(), blob.to_string()],
                |row| row.get(0),
            )?;
            return if stored == epoch.to_string() {
                Ok(())
            } else {
                Err(StoreError::BadBlob)
            };
        }
        Err(StoreError::Io(io::Error::other(
            "the stored file keeps disappearing",
        )))
    }

    /// Reads a legacy-epoch blob. New code uses [`Store::get_blob_for`].
    pub fn get_blob(&self, vault: VaultId, blob: BlobId) -> Result<Vec<u8>> {
        self.get_blob_for(vault, None, blob, KeyEpoch::INITIAL)
    }

    /// Reads a blob only if the caller holds its epoch (or is the test
    /// caller with `None` for a legacy blob).
    pub fn get_blob_for(
        &self,
        vault: VaultId,
        device: Option<DeviceId>,
        blob: BlobId,
        epoch: KeyEpoch,
    ) -> Result<Vec<u8>> {
        if let Some(device) = device
            && !self.device_has_epoch(vault, device, epoch)?
        {
            return Err(StoreError::NotFound);
        }
        let known: Option<(i64, String)> = self
            .database()
            .query_row(
                "SELECT size, key_epoch FROM blobs WHERE vault_id = ?1 AND blob_id = ?2",
                params![vault.to_string(), blob.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((size, stored_epoch)) = known else {
            return Err(StoreError::NotFound);
        };
        if stored_epoch != epoch.to_string() {
            return Err(StoreError::NotFound);
        }
        // Bound the read by the recorded size, so a replaced or grown blob
        // file cannot make the server allocate unboundedly.
        let limit = u64::try_from(size)
            .ok()
            .filter(|size| *size <= MAX_BLOB as u64)
            .ok_or(StoreError::BadBlob)?;
        use std::io::Read as _;
        let mut bytes = Vec::new();
        File::open(self.blob_path(vault, blob))?
            .take(limit + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 != limit || BlobId::of(&bytes) != blob {
            return Err(StoreError::BadBlob);
        }
        Ok(bytes)
    }

    /// Legacy helper for tests.
    pub fn missing_blobs(&self, vault: VaultId, blobs: &[BlobId]) -> Result<Vec<BlobId>> {
        let pairs: Vec<_> = blobs
            .iter()
            .map(|blob| (*blob, KeyEpoch::INITIAL))
            .collect();
        Ok(self
            .missing_blobs_for(vault, None, &pairs)?
            .into_iter()
            .map(|(blob, _)| blob)
            .collect())
    }

    /// The blobs among `blobs` that the server does not have, for a caller
    /// that must hold every named epoch.
    pub fn missing_blobs_for(
        &self,
        vault: VaultId,
        device: Option<DeviceId>,
        blobs: &[(BlobId, KeyEpoch)],
    ) -> Result<Vec<(BlobId, KeyEpoch)>> {
        // Do not hold the database lock while checking epoch access: that
        // check takes the same lock. The browser's new-epoch push calls this
        // endpoint, so a nested lock here hangs the sync round silently.
        sequence(&self.database(), vault)?;
        if let Some(device) = device {
            for (_, epoch) in blobs {
                if !self.device_has_epoch(vault, device, *epoch)? {
                    return Err(StoreError::NotFound);
                }
            }
        }
        let database = self.database();
        let mut absent = Vec::new();
        for (blob, epoch) in blobs {
            let found: Option<i64> = database
                .query_row(
                    "SELECT 1 FROM blobs WHERE vault_id = ?1 AND blob_id = ?2 AND key_epoch = ?3",
                    params![vault.to_string(), blob.to_string(), epoch.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            if found.is_none() && !absent.contains(&(*blob, *epoch)) {
                absent.push((*blob, *epoch));
            }
        }
        Ok(absent)
    }

    /// Applies a push whole, or reports why not; see `PushResult`.
    pub fn push(&self, vault: VaultId, device: DeviceId, push: &Push) -> Result<PushResult> {
        if let Err(reason) = push.validate() {
            return Ok(PushResult::Invalid { reason });
        }
        // Bound what one push makes the server decode and store: a version's
        // metadata and chunk list are attacker-controlled spellings of a
        // sealed object and a file's chunking, and neither may grow without
        // limit inside the 1 MiB body cap.
        for version in &push.versions {
            if version.metadata.len() > MAX_METADATA * 4 / 3 + 16 {
                return Ok(invalid("metadata is too large"));
            }
            match base64::engine::general_purpose::STANDARD.decode(&version.metadata) {
                Ok(decoded) if decoded.len() > MAX_METADATA => {
                    return Ok(invalid("metadata is too large"));
                }
                Ok(_) => {}
                Err(_) => return Ok(invalid("metadata is not base64")),
            }
            if let Content::Chunks { blobs } = &version.content
                && blobs.len() > MAX_CHUNKS
            {
                return Ok(invalid("a version names too many chunks"));
            }
        }
        for version in &push.versions {
            if !self.device_has_epoch(vault, device, version.key_epoch)? {
                return Ok(PushResult::Invalid {
                    reason: "epoch_not_available".into(),
                });
            }
        }
        let mut database = self.database();
        let transaction = database.transaction()?;
        // A version goes in only under the initial epoch or a canonical one,
        // checked in the push's own transaction: a rotation that lost the
        // epoch race to a lower epoch must not write heads nobody else can
        // open (the winner's publish clears `canonical` in its transaction).
        for version in &push.versions {
            if version.key_epoch.is_initial() {
                continue;
            }
            let canonical: Option<i64> = transaction
                .query_row(
                    "SELECT canonical FROM epochs WHERE vault_id = ?1 AND epoch = ?2",
                    params![vault.to_string(), version.key_epoch.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            if canonical != Some(1) {
                return Ok(PushResult::Invalid {
                    reason: "epoch_not_current".into(),
                });
            }
        }
        let mut sequence = sequence(&transaction, vault)?;

        // A repeated push returns its earlier result.
        let mut earlier = Vec::new();
        for version in &push.versions {
            let stored: Option<(i64, String)> = transaction
                .query_row(
                    "SELECT seq, body FROM versions WHERE vault_id = ?1 AND version_id = ?2",
                    params![vault.to_string(), version.version_id.to_string()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            if let Some((seq, body)) = stored {
                if body != body_of(version) {
                    // Retained CAS losers (seq 0) never count as replays:
                    // a corrected re-push of the same version carries the
                    // same id with the parent fixed. Only a sequenced
                    // version id reused differently is refused.
                    if from_sql(seq) > 0 {
                        return Ok(invalid("a version id was reused with different contents"));
                    }
                }
                // Retained CAS losers (seq 0) are not replay answers: a
                // group replay must still apply whole. Only real
                // sequenced pushes count as earlier results.
                if from_sql(seq) > 0 {
                    earlier.push(from_sql(seq));
                }
            }
        }
        if !earlier.is_empty() {
            return Ok(if earlier.len() == push.versions.len() {
                PushResult::Accepted { seqs: earlier }
            } else {
                invalid("part of this group was pushed before with other versions")
            });
        }

        let blobs: Vec<(BlobId, KeyEpoch)> = push
            .versions
            .iter()
            .flat_map(|version| match &version.content {
                Content::Chunks { blobs } => blobs
                    .iter()
                    .map(|blob| (*blob, version.key_epoch))
                    .collect::<Vec<_>>(),
                _ => Vec::new(),
            })
            .collect();
        let absent: Vec<BlobId> = {
            let mut absent = Vec::new();
            for (blob, epoch) in &blobs {
                let found: Option<i64> = transaction
                    .query_row(
                        "SELECT 1 FROM blobs WHERE vault_id = ?1 AND blob_id = ?2 AND key_epoch = ?3",
                        params![vault.to_string(), blob.to_string(), epoch.to_string()],
                        |row| row.get(0),
                    )
                    .optional()?;
                if found.is_none() && !absent.contains(blob) {
                    absent.push(*blob);
                }
            }
            absent
        };
        if !absent.is_empty() {
            return Ok(PushResult::MissingBlobs { blobs: absent });
        }

        let mut conflicts = Vec::new();
        let mut created = Vec::new();
        for version in &push.versions {
            let head: Option<(String, i64)> = transaction
                .query_row(
                    "SELECT version_id, created_seq FROM heads WHERE vault_id = ?1 AND file_id = ?2",
                    params![vault.to_string(), version.file_id.to_string()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let current = head.as_ref().map(|(id, _)| id.clone());
            if current != version.parent.map(|parent| parent.to_string()) {
                if head.is_some() {
                    conflicts.push(version.file_id);
                } else {
                    // The parent names a file the server never had.
                    return Ok(invalid("a parent is not a known version of its file"));
                }
            }
            created.push(head.map(|(_, created)| from_sql(created)));
        }
        if !conflicts.is_empty() {
            // Preserve each losing version as retained history (no head
            // move, no sequence bump): its bytes are the other side of a
            // pending conflict every device must be able to fetch. The
            // version is stored under its own id; file_versions lists it.
            for version in &push.versions {
                if conflicts.contains(&version.file_id) {
                    let stored: Option<i64> = transaction
                        .query_row(
                            "SELECT 1 FROM versions WHERE vault_id = ?1 AND version_id = ?2",
                            params![vault.to_string(), version.version_id.to_string()],
                            |row| row.get(0),
                        )
                        .optional()?;
                    if stored.is_none() {
                        // Retained rows carry seq 0; heads/changes queries
                        // order by seq and join heads, so seq-0 rows are
                        // invisible there and visible to file_versions.
                        transaction.execute(
                            "INSERT INTO versions (vault_id, seq, version_id, file_id, body, device_id) VALUES (?1, 0, ?2, ?3, ?4, ?5)",
                            params![vault.to_string(), version.version_id.to_string(), version.file_id.to_string(), body_of(version), device.to_string()],
                        )?;
                    }
                }
            }
            let heads = conflicts
                .iter()
                .map(|file| head_of(&transaction, vault, *file))
                .collect::<Result<Vec<_>>>()?;
            transaction.commit()?;
            return Ok(PushResult::Conflict { heads });
        }

        // A retained CAS loser with the same version id (seq 0) is
        // superseded by this accepted push: remove it so the INSERT
        // below does not collide on the version id.
        for version in &push.versions {
            transaction.execute(
                "DELETE FROM versions WHERE vault_id = ?1 AND version_id = ?2 AND seq = 0",
                params![vault.to_string(), version.version_id.to_string()],
            )?;
        }
        let mut seqs = Vec::with_capacity(push.versions.len());
        for (version, created) in push.versions.iter().zip(created) {
            sequence = sequence
                .checked_add(1)
                .ok_or(StoreError::Io(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "vault sequence overflow",
                )))?;
            transaction.execute(
                "INSERT INTO versions (vault_id, seq, version_id, file_id, body, device_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    vault.to_string(),
                    to_sql(sequence),
                    version.version_id.to_string(),
                    version.file_id.to_string(),
                    body_of(version),
                    device.to_string(),
                ],
            )?;
            transaction.execute(
                "INSERT INTO heads (vault_id, file_id, version_id, seq, created_seq)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (vault_id, file_id)
                 DO UPDATE SET version_id = excluded.version_id, seq = excluded.seq",
                params![
                    vault.to_string(),
                    version.file_id.to_string(),
                    version.version_id.to_string(),
                    to_sql(sequence),
                    to_sql(created.unwrap_or(sequence)),
                ],
            )?;
            seqs.push(sequence);
        }
        transaction.execute(
            "UPDATE vaults SET sequence = ?1 WHERE vault_id = ?2",
            params![to_sql(sequence), vault.to_string()],
        )?;
        transaction.commit()?;
        Ok(PushResult::Accepted { seqs })
    }
}

fn invalid(reason: &str) -> PushResult {
    PushResult::Invalid {
        reason: reason.into(),
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs())
}

fn random_error(error: getrandom::Error) -> StoreError {
    StoreError::Io(io::Error::other(error.to_string()))
}

pub(crate) fn random_hex(bytes: usize) -> Result<String> {
    let mut data = vec![0u8; bytes];
    getrandom::fill(&mut data).map_err(random_error)?;
    Ok(data.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Creates the database owner-only (and tightens an existing one) before
/// SQLite opens it. SQLite gives `-wal` and `-shm` the database's mode, so
/// they are owner-only too.
pub(crate) fn private_database(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(path)?;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
    }
    Ok(())
}

/// Writes `bytes` beside `path` and moves them into place, flushed.
fn store_file(directory: &Path, path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut suffix = [0u8; 8];
    getrandom::fill(&mut suffix).map_err(|error| io::Error::other(error.to_string()))?;
    let staged = directory.join(format!(
        ".upload-{}",
        suffix
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    ));
    let result = (|| {
        let mut file = File::create_new(&staged)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&staged, path)?;
        // Windows cannot open a directory as a file to flush it.
        #[cfg(unix)]
        File::open(directory)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&staged);
    }
    result
}

fn write_private(path: &Path, text: &str) -> io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path)?;
    file.write_all(text.as_bytes())?;
    file.write_all(b"\n")?;
    file.sync_all()
}

/// The kind and lease of a device being inserted.
struct NewDevice {
    kind: DeviceKind,
    read_only: bool,
    expires_at: Option<u64>,
    created_at: u64,
}

impl NewDevice {
    fn durable(now: u64) -> Self {
        Self {
            kind: DeviceKind::Device,
            read_only: false,
            expires_at: None,
            created_at: now,
        }
    }
}

/// Whether a device that has ended (revoked, or a session past its lease)
/// still holds the current canonical epoch key, so a remaining device should
/// rotate. At the root epoch every device ever paired holds the key; after a
/// rotation only the devices with a wrap for the current epoch do.
fn rotation_due(connection: &Connection, vault: VaultId, now: u64) -> Result<bool> {
    let current: Option<String> = connection
        .query_row(
            "SELECT e.epoch FROM epochs e WHERE e.vault_id = ?1 AND e.canonical = 1
               AND NOT EXISTS (SELECT 1 FROM epochs c WHERE c.vault_id = e.vault_id
                               AND c.canonical = 1 AND c.parent = e.epoch)
             ORDER BY e.epoch LIMIT 1",
            [vault.to_string()],
            |row| row.get(0),
        )
        .optional()?;
    let ended = "(d.revoked = 1 OR (d.expires_at IS NOT NULL AND d.expires_at <= ?2))";
    let found: Option<i64> = match current {
        None => connection
            .query_row(
                &format!("SELECT 1 FROM devices d WHERE d.vault_id = ?1 AND {ended} LIMIT 1"),
                params![vault.to_string(), to_sql(now)],
                |row| row.get(0),
            )
            .optional()?,
        Some(epoch) => connection
            .query_row(
                &format!(
                    "SELECT 1 FROM devices d JOIN epoch_wraps w
                       ON w.vault_id = d.vault_id AND w.device_id = d.device_id AND w.epoch = ?3
                     WHERE d.vault_id = ?1 AND {ended} LIMIT 1"
                ),
                params![vault.to_string(), to_sql(now), epoch],
                |row| row.get(0),
            )
            .optional()?,
    };
    Ok(found.is_some())
}

fn valid_hex_pub(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn insert_device_with_id(
    transaction: &Transaction<'_>,
    vault: VaultId,
    device: DeviceId,
    name: &str,
    new: &NewDevice,
    signing_public: Option<&str>,
    wrapping_public: Option<&str>,
) -> Result<(DeviceId, String)> {
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret).map_err(random_error)?;
    let token: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
    let changed = transaction.execute(
        "INSERT INTO devices
             (token_sha256, device_id, vault_id, name, kind, read_only, expires_at, created_at, signing_public, wrapping_public)
         SELECT ?1, ?2, vault_id, ?3, ?5, ?6, ?7, ?8, ?9, ?10 FROM vaults WHERE vault_id = ?4",
        params![
            digest(&token),
            device.to_string(),
            name,
            vault.to_string(),
            new.kind.as_sql(),
            i64::from(new.read_only),
            new.expires_at.map(to_sql),
            to_sql(new.created_at),
            signing_public,
            wrapping_public,
        ],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound);
    }
    Ok((device, token))
}

pub(crate) fn digest(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A client-supplied sequence (`?after=`, a checkpoint's `at_seq`) can
/// exceed `i64::MAX`; saturating keeps the comparison honest (nothing is
/// stored past the largest sequence) instead of panicking the handler.
/// Stored sequences are written through this too and are counted up from
/// zero, so saturation there only bites after 2^63 versions.
fn to_sql(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

/// Stored sequences are never negative; a damaged row reads as sequence
/// zero rather than panicking the read path.
fn from_sql(value: i64) -> u64 {
    u64::try_from(value).unwrap_or(0)
}

/// The stored form of a version: its canonical JSON.
fn body_of(version: &Version) -> String {
    serde_json::to_string(version).expect("versions serialize")
}

fn sequence(connection: &Connection, vault: VaultId) -> Result<u64> {
    connection
        .query_row(
            "SELECT sequence FROM vaults WHERE vault_id = ?1",
            [vault.to_string()],
            |row| row.get(0),
        )
        .optional()?
        .map(from_sql)
        .ok_or(StoreError::NotFound)
}

fn query_versions(
    connection: &Connection,
    sql: &str,
    parameters: impl rusqlite::Params,
) -> Result<Vec<Sequenced>> {
    let mut statement = connection.prepare_cached(sql)?;
    let rows = statement.query_map(parameters, |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    rows.map(|row| {
        let (seq, created, body) = row?;
        let version = serde_json::from_str(&body)
            .map_err(|error| StoreError::Io(io::Error::new(io::ErrorKind::InvalidData, error)))?;
        Ok(Sequenced {
            seq: from_sql(seq),
            file_created: from_sql(created),
            version,
            source: None,
        })
    })
    .collect()
}

/// Names the chunks behind each inherited content, following parents. The
/// walk is bounded and cycle-safe: a stored cycle (two versions inheriting
/// each other) or an over-long chain stops instead of looping forever.
fn with_sources(connection: &Connection, vault: VaultId, versions: &mut [Sequenced]) -> Result<()> {
    for sequenced in versions {
        let mut parent = sequenced.version.parent;
        let mut seen = std::collections::HashSet::new();
        seen.insert(sequenced.version.version_id);
        while sequenced.version.content == Content::Inherit {
            let Some(id) = parent else { break };
            if !seen.insert(id) {
                break;
            }
            if seen.len() > MAX_INHERIT_DEPTH {
                break;
            }
            let body: Option<String> = connection
                .query_row(
                    "SELECT body FROM versions WHERE vault_id = ?1 AND version_id = ?2",
                    params![vault.to_string(), id.to_string()],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(body) = body else { break };
            let ancestor: Version = serde_json::from_str(&body).map_err(|error| {
                StoreError::Io(io::Error::new(io::ErrorKind::InvalidData, error))
            })?;
            match ancestor.content {
                Content::Chunks { blobs } => {
                    sequenced.source = Some(Source {
                        version_id: ancestor.version_id,
                        key_epoch: ancestor.key_epoch,
                        blobs,
                    });
                    break;
                }
                Content::Inherit => parent = ancestor.parent,
                Content::Tombstone => break,
            }
        }
    }
    Ok(())
}

fn head_of(transaction: &Transaction<'_>, vault: VaultId, file: FileId) -> Result<Sequenced> {
    query_versions(
        transaction,
        "SELECT h.seq, h.created_seq, v.body FROM heads h
         JOIN versions v ON v.vault_id = h.vault_id AND v.seq = h.seq
         WHERE h.vault_id = ?1 AND h.file_id = ?2",
        params![vault.to_string(), file.to_string()],
    )?
    .pop()
    .ok_or(StoreError::NotFound)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two devices that save the same text send the same bytes, often at the
    /// same moment. Neither may be refused.
    #[test]
    fn the_same_blob_sent_twice_at_once_is_stored_once() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let vault = store.create_vault().unwrap();
        let bytes = b"the same bytes";
        let blob = BlobId::of(bytes);
        store.put_blob(vault, blob, bytes).unwrap();
        // The moment is short, so there are many: the row goes away again and
        // again while four devices send.
        let sending = std::sync::atomic::AtomicUsize::new(4);
        std::thread::scope(|scope| {
            let sent: Vec<_> = (0..4)
                .map(|_| {
                    scope.spawn(|| {
                        let refused = (0..1500)
                            .filter_map(|_| store.put_blob(vault, blob, bytes).err())
                            .next();
                        sending.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
                        refused
                    })
                })
                .collect();
            while sending.load(std::sync::atomic::Ordering::Relaxed) > 0 {
                store.database().execute("DELETE FROM blobs", []).unwrap();
            }
            for one in sent {
                assert!(one.join().unwrap().is_none(), "a device was refused");
            }
        });
        store.put_blob(vault, blob, bytes).unwrap();
        assert_eq!(store.get_blob(vault, blob).unwrap(), bytes);
    }

    /// The cleanup may take a file away while the same bytes are sent again:
    /// a row must never stand for a file that is gone.
    #[test]
    fn a_blob_sent_during_the_cleanup_keeps_its_file() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let vault = store.create_vault().unwrap();
        let bytes = b"the same bytes";
        let blob = BlobId::of(bytes);
        let path = store.blob_path(vault, blob);
        let done = std::sync::atomic::AtomicBool::new(false);
        let mut kept = true;
        let mut stored = 0;
        std::thread::scope(|scope| {
            scope.spawn(|| {
                // What the cleanup does with a blob that nothing names; now and
                // then slowly enough for an upload to get through.
                let mut turn = 0;
                while !done.load(std::sync::atomic::Ordering::Relaxed) {
                    let database = store.database();
                    database
                        .execute(
                            "DELETE FROM blobs WHERE vault_id = ?1 AND blob_id = ?2",
                            params![vault.to_string(), blob.to_string()],
                        )
                        .unwrap();
                    let _ = fs::remove_file(&path);
                    drop(database);
                    turn += 1;
                    std::thread::sleep(Duration::from_micros(if turn % 4 == 0 {
                        5_000 * turn
                    } else {
                        200
                    }));
                }
            });
            for _ in 0..200 {
                // Losing the race eight times in a row is an answer, too.
                stored += u32::from(store.put_blob(vault, blob, bytes).is_ok());
                let database = store.database();
                let rows: i64 = database
                    .query_row("SELECT COUNT(*) FROM blobs", [], |row| row.get(0))
                    .unwrap();
                kept &= rows == 0 || path.exists();
            }
            done.store(true, std::sync::atomic::Ordering::Relaxed);
        });
        assert!(kept, "a row without its file");
        assert!(stored > 0, "no upload got through");
    }

    #[test]
    fn heads_pages_are_indexed_by_sequence() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let database = store.database();
        let index: Option<String> = database
            .query_row(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'heads_by_sequence'",
                [],
                |row| row.get(0),
            )
            .optional()
            .unwrap();
        assert_eq!(index.as_deref(), Some("heads_by_sequence"));
    }
}
