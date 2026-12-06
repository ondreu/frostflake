# Sync design (draft for review)

Status: proposal, December 6, 2026. It refines section 14 of the
[design draft](design-draft.md) into something we can build and test step by
step. Nothing here is implemented yet. Open questions are marked **Q**.

## Goals and limits

- One vault on several devices: Linux and Windows desktop, Android, web, and
  the NAS endpoint that Hermes uses through MCP. A small saved edit shows up
  on a second active client within two seconds on a stable connection.
- The server stores encrypted revisions and never sees note text, file names,
  or paths (E2EE is the default for new vaults). It cannot merge; endpoints
  merge.
- Offline first: every client keeps a full local replica and an outgoing
  queue that survives restarts. Sync never blocks an edit.
- No silent loss: a write is accepted only against the head it was based on;
  otherwise the client merges or keeps both versions and shows a conflict.
- Same revision model as today: a note revision is the SHA-256 of its bytes,
  and every write through the core is revision-checked.
- Out of scope for the first version: P2P (same model later), attachments
  larger than a configurable limit (default 50 MiB), share links, history
  browsing in the UI (the server keeps the history, so it can come later).

## Model

### Files and versions

- Every synced file has a random 128-bit `file_id`, chosen by the client that
  creates it. A rename keeps the `file_id`, so history and open drafts follow
  the note. The path is an encrypted attribute of a version.
- A **version** is immutable: `version_id` (random 128-bit), `file_id`,
  `parent` (the version it replaces, or none for a creation), `blob` (the
  encrypted content, or none for a tombstone), and an encrypted metadata
  record: path, plaintext revision (SHA-256 of the bytes), size, device, time.
- The server keeps, per file, the **head**: the version that won the last
  compare-and-swap. Every accepted version gets the next vault **sequence
  number**, which orders the change feed.

### Writes: compare-and-swap, as in the core

A client pushes a version with `parent = the head it last saw`. The server
accepts it only if `parent` is still the head, in one transaction, and
returns the new sequence number. Otherwise it returns `conflict` with the
current head, and the client:

1. downloads the head,
2. three-way merges its change against the common parent (it keeps the
   parent's plaintext in its local sync state; see below),
3. pushes the merge result with `parent = head`.

If the text merge has overlapping changes, the client keeps its own bytes as
a new file next to the note (`Note (conflict, Device, 2026-12-06 14.03).md`),
pushes the server's version as the note, and reports the conflict in the UI
and in MCP. The same rule applies to a delete that races an edit: the edit
wins and the delete is reported.

This is the same contract as `edit_note` with `expected_revision`, one level
up, so the core's existing write path, recovery records, and audit stay as
they are: a pulled version is written into the local replica through the
normal revision-checked write, with the local revision as the expected one.

### Path collisions

Two devices can create `Daily/2026-12-06.md` independently: two `file_id`s
claim one path. The server cannot see paths, so clients resolve it: the
version with the lower sequence number keeps the path, the other is renamed
`Daily/2026-12-06 (2).md` by the first client that notices, through a normal
versioned rename. Daily notes created by templates are the common case, so
the client merges the two when one of them is still identical to the
template (**Q1**: is that worth it in the first version?).

### Local sync state

Kept outside the vault, next to the batch and recovery state, per device:

- the device id and token, the server URL, the vault key (or a reference to
  the OS keystore),
- the last applied sequence number,
- per `file_id`: path, last synced `version_id`, and the plaintext of that
  version (the merge base). Bases are stored content-addressed by revision,
  so unchanged notes cost nothing extra,
- the outgoing queue: local changes not yet accepted, each with its parent
  version. Entries are written and fsynced before a push, sealed like batch
  journals (`format`, `sha256`).

### Detecting local changes

- Writes through the core (desktop, web, Android, MCP) notify the sync
  client directly with the new revision.
- External edits (Obsidian, a text editor, another sync tool on an external
  vault) are found by a file watcher and a scan on start and on resume:
  compare size and mtime, then the revision. A changed file becomes an
  outgoing version based on its last synced version.
- A managed vault (default for new vaults) only changes through the core, so
  the scan is a safety net there.

## Server

- A new crate, `pkm-sync-server` (axum, like `pkm-mcp` HTTP), and a client
  library, `pkm-sync`, used by desktop, Android, web (through WASM), and the
  NAS endpoint.
- Storage: SQLite for vaults, devices, heads, versions, and the sequence;
  blobs as files named by their hash under a per-vault directory, written
  with the same staged, fsynced, renamed, directory-synced pattern as notes.
  The server keeps every version until a retention policy says otherwise
  (default: keep all; pruning is a later admin command).
- HTTP API, all under `/v1/vaults/{vault_id}`, authenticated with a device
  bearer token (stored as a SHA-256 digest, as in `PKM_MCP_CLIENTS`):
  - `GET  /changes?after=SEQ&limit=N` returns versions in sequence order and
    the current sequence; the client pages until it is current.
  - `GET  /blobs/{hash}` and `PUT /blobs/{hash}` (idempotent, the server
    checks the hash of what it receives, resumable with `Content-Range`).
  - `POST /versions` pushes one to 50 versions; each is accepted or
    rejected independently (`conflict` with the head, `missing_blob`,
    `too_large`), like batch items. Pushing the same `version_id` again
    returns the earlier result, so a retry after a lost reply is safe.
  - `GET  /events` is an SSE stream of `{"seq": N}` when the head sequence
    advances; long polling (`GET /changes?after=SEQ&wait=25`) is the
    fallback. Clients that miss events lose nothing: they read `/changes`.
- The same Host and Origin checks, body limit, and `X-Accel-Buffering: no`
  as `pkm-mcp --http`, behind Caddy on the NAS.

## Encryption

- A random 256-bit vault key per vault. Blob and metadata encryption:
  XChaCha20-Poly1305 with a random nonce per object; the associated data
  binds `vault_id`, `file_id`, and `version_id`, so the server cannot move a
  blob or metadata record to another file or version unnoticed.
- Blob names: `HMAC-SHA-256(vault_key, plaintext)` so identical content is
  stored once without revealing it. **Q2**: the HMAC leaks equality of
  content across files (for example, two empty notes). Acceptable?
- What the server still learns: the number of files and versions, sizes
  (padded to 4 KiB buckets **Q3**), timing, and which device wrote what.
- Devices and keys (OPEN-4), first version: the first device creates the
  vault and shows a recovery key (a 24-word code). Adding a device needs a
  pairing code from an existing device or the recovery key; the server only
  ever sees the device token, never the vault key. Revoking a device revokes
  its token; rotating the vault key re-encrypts the head versions and is a
  later step. Losing all devices and the recovery key loses the vault, by
  design; the UI says so when the key is shown.
- Unencrypted vaults (explicit opt-out) use the same protocol with a null
  cipher, so the server can later offer web access without a key.

## Clients by platform

- **Linux and Windows desktop.** The sync client runs in the Tauri process
  next to the vault, with state in the app data directory. Windows needs its
  own durable write (no `renameat2`; `ReplaceFileW` or `MoveFileExW` with
  write-through) and the same tests as Linux.
- **Android.** Tauri mobile, same Rust client; a managed vault in app
  storage. Sync runs while the app is in the foreground, plus a WorkManager
  job for periodic catch-up (**Q4**: worth it in the prototype?).
- **Web.** The core and `pkm-sync` compiled to WASM; the local replica in
  OPFS (Chromium, Firefox, WebKit), keys in IndexedDB as non-extractable
  WebCrypto keys where possible. SSE works in all browsers. The service
  worker does not sync in the background in the first version.
- **NAS endpoint for Hermes.** A headless `pkm-sync` client keeps a replica
  on the NAS, and `pkm-mcp` serves that replica as it does today. It holds
  the vault key, so it is a trusted endpoint (the user authorizes it
  explicitly, scoped by the existing per-client folder scopes and audit).
  MCP writes become outgoing versions like desktop writes.

## Order of work and verification

1. Protocol types and the encryption envelope in a new `pkm-sync` crate,
   with property tests (round trip, tampered ciphertext refused, AD binding).
2. `pkm-sync-server` with SQLite and blobs; integration tests for
   compare-and-swap, idempotent pushes, paging, SSE, and restart.
3. The client: scan, outgoing queue, push and pull, three-way merge, conflict
   copies; two clients and one server in one test process, then as separate
   processes on synthetic vaults (byte preservation outside merged ranges,
   external edits, crashes at named points as in `crash_mcp.py`).
4. Desktop integration (status in the top bar, conflict list), then the NAS
   endpoint with Hermes, then web and Android.
5. Latency check: a small edit visible on the second client within two
   seconds, locally and between the X13 and the NAS.
