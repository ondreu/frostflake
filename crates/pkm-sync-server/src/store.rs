//! The server's durable state: SQLite (WAL, `synchronous=FULL`) for vaults,
//! devices, versions, heads, and the sequence; blob files named by their
//! ciphertext hash. A version is inserted only when all of its blobs are
//! stored, and a push is applied whole or not at all.

use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use pkm_sync::{
    BlobId, Changes, Content, DeviceId, FileId, Heads, Push, PushResult, Sequenced, Source,
    VaultId, Version, VersionId, envelope::MAX_BLOB,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use sha2::{Digest, Sha256};

#[derive(Debug)]
pub enum StoreError {
    /// The vault does not exist or the token does not grant it; the two are
    /// indistinguishable on purpose.
    NotFound,
    /// A blob's bytes do not hash to its id, or it is too large.
    BadBlob,
    Database(rusqlite::Error),
    Io(io::Error),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => formatter.write_str("not found"),
            Self::BadBlob => formatter.write_str("blob does not match its id"),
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

pub struct Store {
    database: Mutex<Connection>,
    root: PathBuf,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS vaults (
    vault_id TEXT PRIMARY KEY,
    sequence INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS devices (
    token_sha256 TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    vault_id TEXT NOT NULL REFERENCES vaults,
    name TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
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
    PRIMARY KEY (vault_id, blob_id)
) STRICT;
";

impl Store {
    /// Opens or creates the store in `root`, a private directory.
    pub fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root.join("blobs"))?;
        let connection = Connection::open(root.join("sync.sqlite3"))?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        connection.pragma_update(None, "foreign_keys", "ON")?;
        connection.execute_batch(SCHEMA)?;
        Ok(Self {
            database: Mutex::new(connection),
            root: root.to_owned(),
        })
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

    /// Adds a device and returns its new token, shown once; only its digest
    /// is stored.
    pub fn add_device(&self, vault: VaultId, name: &str) -> Result<(DeviceId, String)> {
        let random = |error: getrandom::Error| io::Error::other(error.to_string());
        let device = DeviceId::random().map_err(random)?;
        let mut secret = [0u8; 32];
        getrandom::fill(&mut secret).map_err(random)?;
        let token: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
        let changed = self.database().execute(
            "INSERT INTO devices (token_sha256, device_id, vault_id, name)
             SELECT ?1, ?2, vault_id, ?3 FROM vaults WHERE vault_id = ?4",
            params![digest(&token), device.to_string(), name, vault.to_string()],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound);
        }
        Ok((device, token))
    }

    pub fn revoke_device(&self, device: DeviceId) -> Result<()> {
        self.database().execute(
            "UPDATE devices SET revoked = 1 WHERE device_id = ?1",
            [device.to_string()],
        )?;
        Ok(())
    }

    /// The device a token belongs to, if it may use `vault`.
    pub fn authenticate(&self, vault: VaultId, token: &str) -> Result<DeviceId> {
        let device: Option<String> = self
            .database()
            .query_row(
                "SELECT device_id FROM devices
                 WHERE token_sha256 = ?1 AND vault_id = ?2 AND revoked = 0",
                params![digest(token), vault.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        device
            .and_then(|device| device.parse().ok())
            .ok_or(StoreError::NotFound)
    }

    pub fn sequence(&self, vault: VaultId) -> Result<u64> {
        sequence(&self.database(), vault)
    }

    pub fn heads(&self, vault: VaultId) -> Result<Heads> {
        let mut database = self.database();
        let transaction = database.transaction()?;
        let sequence = sequence(&transaction, vault)?;
        let heads = query_versions(
            &transaction,
            "SELECT h.seq, h.created_seq, v.body FROM heads h
             JOIN versions v ON v.vault_id = h.vault_id AND v.seq = h.seq
             WHERE h.vault_id = ?1 ORDER BY h.seq",
            params![vault.to_string()],
        )?;
        let mut heads = heads;
        with_sources(&transaction, vault, &mut heads)?;
        transaction.commit()?;
        Ok(Heads { sequence, heads })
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

    fn blob_path(&self, vault: VaultId, blob: BlobId) -> PathBuf {
        let name = blob.to_string();
        self.root
            .join("blobs")
            .join(vault.to_string())
            .join(&name[..2])
            .join(name)
    }

    /// Stores a blob durably; storing it again is harmless.
    pub fn put_blob(&self, vault: VaultId, blob: BlobId, bytes: &[u8]) -> Result<()> {
        if bytes.len() > MAX_BLOB || BlobId::of(bytes) != blob {
            return Err(StoreError::BadBlob);
        }
        sequence(&self.database(), vault)?;
        let path = self.blob_path(vault, blob);
        let directory = path.parent().expect("blob paths have a folder");
        fs::create_dir_all(directory)?;
        if !path.exists() {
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
                fs::rename(&staged, &path)?;
                File::open(directory)?.sync_all()
            })();
            if result.is_err() {
                let _ = fs::remove_file(&staged);
            }
            result?;
        }
        self.database().execute(
            "INSERT OR IGNORE INTO blobs (vault_id, blob_id, size) VALUES (?1, ?2, ?3)",
            params![vault.to_string(), blob.to_string(), bytes.len() as i64],
        )?;
        Ok(())
    }

    pub fn get_blob(&self, vault: VaultId, blob: BlobId) -> Result<Vec<u8>> {
        let known: Option<i64> = self
            .database()
            .query_row(
                "SELECT size FROM blobs WHERE vault_id = ?1 AND blob_id = ?2",
                params![vault.to_string(), blob.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        if known.is_none() {
            return Err(StoreError::NotFound);
        }
        Ok(fs::read(self.blob_path(vault, blob))?)
    }

    /// The blobs among `blobs` that the server does not have.
    pub fn missing_blobs(&self, vault: VaultId, blobs: &[BlobId]) -> Result<Vec<BlobId>> {
        let database = self.database();
        sequence(&database, vault)?;
        missing(&database, vault, blobs)
    }

    /// Applies a push whole, or reports why not; see `PushResult`.
    pub fn push(&self, vault: VaultId, device: DeviceId, push: &Push) -> Result<PushResult> {
        if let Err(reason) = push.validate() {
            return Ok(PushResult::Invalid { reason });
        }
        let mut database = self.database();
        let transaction = database.transaction()?;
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
                    return Ok(invalid("a version id was reused with different contents"));
                }
                earlier.push(from_sql(seq));
            }
        }
        if !earlier.is_empty() {
            return Ok(if earlier.len() == push.versions.len() {
                PushResult::Accepted { seqs: earlier }
            } else {
                invalid("part of this group was pushed before with other versions")
            });
        }

        let blobs: Vec<BlobId> = push
            .versions
            .iter()
            .flat_map(|version| match &version.content {
                Content::Chunks { blobs } => blobs.clone(),
                _ => Vec::new(),
            })
            .collect();
        let absent = missing(&transaction, vault, &blobs)?;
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
            let heads = conflicts
                .iter()
                .map(|file| head_of(&transaction, vault, *file))
                .collect::<Result<Vec<_>>>()?;
            return Ok(PushResult::Conflict { heads });
        }

        let mut seqs = Vec::with_capacity(push.versions.len());
        for (version, created) in push.versions.iter().zip(created) {
            sequence += 1;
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

fn digest(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn to_sql(value: u64) -> i64 {
    i64::try_from(value).expect("sequences fit in i64")
}

fn from_sql(value: i64) -> u64 {
    u64::try_from(value).expect("sequences are not negative")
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

fn missing(connection: &Connection, vault: VaultId, blobs: &[BlobId]) -> Result<Vec<BlobId>> {
    let mut statement =
        connection.prepare_cached("SELECT 1 FROM blobs WHERE vault_id = ?1 AND blob_id = ?2")?;
    let mut absent = Vec::new();
    for blob in blobs {
        if !statement.exists(params![vault.to_string(), blob.to_string()])?
            && !absent.contains(blob)
        {
            absent.push(*blob);
        }
    }
    Ok(absent)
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

/// Names the chunks behind each inherited content, following parents.
fn with_sources(connection: &Connection, vault: VaultId, versions: &mut [Sequenced]) -> Result<()> {
    for sequenced in versions {
        let mut parent = sequenced.version.parent;
        while sequenced.version.content == Content::Inherit {
            let Some(id) = parent else { break };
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
