-- The server's tables as they were until December 24, 2026, before a
-- passphrase alone could open a vault. Not to be changed.
CREATE TABLE IF NOT EXISTS vaults (
    vault_id TEXT PRIMARY KEY,
    sequence INTEGER NOT NULL,
    recovery_public TEXT,
    owner_signing_public TEXT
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
