# Sync design

Status: revised December 6, 2026, after Iris's review of the first draft.
It refines section 14 of the [design draft](design-draft.md) into something
we can build and test step by step. Nothing here is implemented except the
three-way merge (`pkm_core::merge`). Changes from the first draft are listed
at the end.

## Goals and limits

- One vault on several devices: Linux and Windows desktop, Android, web, and
  the NAS endpoint that Hermes uses through MCP. A small saved edit shows up
  on a second active client within two seconds on a stable connection.
- The server stores encrypted versions and never sees note text, file names,
  or paths (E2EE is the default for new vaults). It cannot merge; endpoints
  merge.
- Offline first: every client keeps a full local replica and an outgoing
  queue that survives restarts. Sync never blocks an edit.
- No silent loss: a write is accepted only against the head it was based on;
  otherwise the client merges or keeps both versions and shows a conflict.
  An unsaved editor draft is never overwritten.
- Same revision model as today: a note revision is the SHA-256 of its bytes,
  and every write through the core is revision-checked.
- Ordering never uses device clocks. The vault sequence orders everything;
  timestamps appear only in display names and the UI.
- Out of scope for the first version: P2P (same model later), deduplication,
  share links, history browsing in the UI (the server keeps all versions, so
  it can come later), background sync on Android and in the browser.

## Model

### Files, versions, and content

- Every synced file has a random 128-bit `file_id`, chosen by the client that
  creates it. A rename keeps the `file_id`, so history and open drafts follow
  the note.
- A **version** is immutable: `version_id` (random 128-bit), `file_id`,
  `parent` (the version it replaces, or none for a creation), an encrypted
  metadata record (path, plaintext revision, plaintext size, device, display
  time), and a content mode:
  - `chunks`: a list of blob ids, each the encryption of up to 4 MiB of the
    file, in order;
  - `inherit`: the same content as `parent` (a rename or move with
    unchanged bytes);
  - `tombstone`: the file was deleted.
- A **blob id** is the SHA-256 of the blob's ciphertext, so the server can
  verify every upload without the key. Every blob is encrypted with a fresh
  random nonce and bound to its file and version (below), so identical
  plaintexts produce different blobs: no deduplication in the first version,
  and no equality leak.
- The server keeps, per file, the **head**: the version that won the last
  compare-and-swap. Every accepted version gets the next vault **sequence
  number**, which orders the change feed. A file's **creation sequence** is
  the sequence of its first version.

### Writes: compare-and-swap, as in the core

A client pushes a version with `parent` set to the head it last saw. The
server accepts it only if `parent` is still the head and every blob it names
is already stored, in one SQLite transaction, and returns the new sequence.
A version is never visible before all of its blobs are complete. Otherwise it
returns `conflict` with the current head (or `missing_blob`), and the client:

1. downloads the head,
2. three-way merges its change against the common parent with
   `pkm_core::merge::merge3` (the parent's plaintext is in its local sync
   state; see below),
3. pushes the merge result with `parent` set to the head.

Retries are bounded (three rounds); a merge that does not converge, or one
that overlaps (`Merge::Conflict`), becomes a **conflict copy**: the client
keeps its queued bytes as a new file next to the note,
`Note (conflict, Device, 2026-12-06 14.03).md` (a free name, found with the
core's equivalent-path check), takes the server's version for the note, and
reports the conflict in the UI and through MCP. Conflict copies are made only
from queued, saved bytes, never from an editor buffer.

Pushing the same `version_id` again returns the earlier result, so a retry
after a lost reply is safe, and the outgoing queue can replay without
duplicates after a crash, sleep, or network change.

### Operation groups

A move rewrites the moved note and every note that links to it; a batch can
create a note and edit another. These are pushed as one **group**: up to 64
versions with a shared `group_id`. The server accepts or rejects a group as a
whole in one transaction; if any member conflicts, nothing is applied and the
client re-plans the whole operation against the new heads (for a move, the
same check as `links_changed` in `apply_batch`). The change feed never ends a
page inside a group, and clients apply a group to the replica only when they
have all of it, so no device ever shows half a move.

### Deletes and late edits

- A delete is a `tombstone` version, pushed with compare-and-swap like any
  other. Tombstones are never pruned in the first version, so an offline
  client cannot resurrect a deleted note.
- A delete that races an edit: the edit wins if it was accepted first; a
  delete pushed against an older parent gets `conflict`, and the client
  shows that the note changed instead of deleting it.
- An edit that arrives for a file whose head is a tombstone becomes a
  conflict copy with the edited bytes, never a silent resurrection.
- A tombstone does not reserve its path. A new file at the same path is a new
  `file_id`.

### Path collisions

Two devices can create `Daily/2026-12-06.md` independently: two live
`file_id`s claim one path. The server cannot see paths, so clients resolve
it deterministically: the file with the lower creation sequence keeps the
path, the other gets the first free name `Daily/2026-12-06 (2).md`. A client
applies the rename immediately when it applies the colliding version, so it
never writes one file over another; the device that created the losing file
pushes the rename as an `inherit` version (every device computes the same
name, so a duplicate push merely conflicts and is dropped). Collisions are
detected with the core's path identity, which folds case and Unicode
normalization (NFC), so `Note.md` and `note.md` collide on every platform,
as they must on Windows and macOS. Templates get no special case in the
first version: two near-identical daily notes are visible and recoverable.

### Local sync state

Kept outside the vault, next to the batch and recovery state, per device:

- the device id and token, the server URL, and the vault key (or a
  reference to the OS keystore),
- the applied vault sequence,
- per `file_id`: path, creation sequence, the last synced `version_id`, and
  the plaintext revision of that version; the plaintexts themselves (merge
  bases) are stored once per revision,
- the outgoing queue: local changes not yet accepted, each with its parent
  version and group. Entries are sealed like batch journals (`format`,
  `sha256`) and written with the same durable-write rules, including
  `sync_failed`.

### One owner per replica

Exactly one process owns a replica's sync state, enforced with a lock file in
the state directory. Every other writer goes through that owner:

- **Desktop, Android, web.** The app process owns the replica; its core
  writes notify the sync client with the new revision.
- **NAS endpoint for Hermes.** `pkm-mcp --http` embeds the sync client: one
  process runs the sync loop and serves MCP, so tool calls always see the
  current replica and MCP writes enter the outgoing queue at once. `pkm-mcp`
  over stdio catches up at start and before read tools (bounded), and pushes
  after each write; an explicit `sync_now` tool covers idle sessions. The NAS
  endpoint holds the vault key, so it is a trusted endpoint that the user
  authorizes explicitly: a compromised NAS exposes plaintext, while the sync
  server still sees only ciphertext, and MCP's folder scopes and audit remain
  the access boundary for agents.

### Pulled versions and open editors

A pulled version is written into the replica through the core's normal
revision-checked write, with the replica's current revision as the expected
one, exactly like an external edit. An open draft in an editor is never
touched: its save is rejected with the current revision, as today, and the
editor offers to merge the draft with `merge3` (base: the revision the draft
started from) or to keep it as a conflict copy.

### Detecting changes made outside the core

External vaults can change through Obsidian, another editor, or another sync
tool. A file watcher and a scan on start and on resume compare size and
mtime, then the revision; a changed file becomes an outgoing version based
on its last synced version. The scan must handle editors that write a
temporary file and rename it, the watcher missing events across sleep, and
the sync client's own writes (recognized by revision, not by timing). A
managed vault (the default for new vaults) changes only through the core, so
the scan is a safety net there.

## Server

- A new crate, `pkm-sync-server` (axum, like `pkm-mcp --http`), and a client
  library, `pkm-sync`, used by desktop, Android, web (through WASM), and
  `pkm-mcp`.
- Storage: SQLite in WAL mode with `synchronous=FULL` for vaults, devices,
  heads, versions, and the sequence; blobs as files named by their id under a
  per-vault directory, written with the staged, fsynced, renamed,
  directory-synced pattern. Orphan blobs (uploaded, never referenced) are
  collected after a grace period. A backup command takes one consistent
  snapshot of the database and the blobs it references; a restore that pairs
  a database with a missing blob fails cleanly.
- HTTP API, all under `/v1/vaults/{vault_id}`, authenticated with a device
  bearer token (stored as a SHA-256 digest, as in `PKM_MCP_CLIENTS`). An
  unknown vault and a forbidden vault return the same error, so vault ids
  cannot be enumerated.
  - `GET  /heads` returns the head of every file and the vault sequence from
    one transaction: the starting point for a new device.
  - `GET  /changes?after=SEQ&at_seq=CHECK&at=VERSION&limit=N` returns
    versions in sequence order and the current sequence, never ending a
    page inside a group; `wait=25` turns it into a long poll. `at` is the
    newest version the client knows the server stored, pulled or pushed by
    itself, and `at_seq` its sequence (default `SEQ`). When the server
    holds another version there or none, or its sequence is below `SEQ`, it
    answers an empty page with `rewound: true` (see "Server restored from a
    backup").
  - A version with inherited content (a rename) comes with `source`, the
    earlier version whose chunks hold its bytes, so a device that never saw
    that version (a new one starting from the heads) can read them; the
    revision in the metadata still checks them.
  - `PUT  /blobs/{id}` stores one blob of at most 4 MiB plus overhead; the
    server checks the SHA-256 of the body and is idempotent. Large files are
    resumable because each chunk is a separate blob: the client re-sends only
    the chunks the server lacks (`POST /blobs/missing` with a list of ids).
    `GET /blobs/{id}` downloads one.
  - `POST /versions` pushes one group (or single versions); each push is
    accepted or rejected as a whole, with `conflict` and the current heads,
    `missing_blob`, or `too_large`. Pushing a known `version_id` returns the
    earlier result.
  - `GET  /events` is an SSE stream: an event `seq` with `id` equal to the
    sequence when the head advances, and a heartbeat comment every 15
    seconds. Clients do not rely on `Last-Event-ID`: every connect and
    reconnect first reads `/changes`. Long polling is the fallback.
- The same Host check, body limit, and `X-Accel-Buffering: no` as
  `pkm-mcp --http`. Browsers reach the server through CORS: only origins
  listed with `--allowed-origin` or `PKM_SYNC_ALLOWED_ORIGINS` get CORS
  headers and preflight answers, and a request with any other `Origin`
  header is refused with `unknown_origin`. Device tokens travel in the
  `Authorization` header, never in cookies, so an allowed origin grants
  nothing without a token. Behind Caddy, SSE needs `flush_interval -1`, no
  compression for `text/event-stream`, and timeouts longer than the long
  poll; `docs/mcp-http.md` will gain the sync server block, tested with a
  proxy restart, 502 and 504 responses, reconnect storms, and a slow client
  that never reads.

## Encryption

- A random 256-bit vault key per vault, and XChaCha20-Poly1305 in Rust on
  every platform (one implementation, tested once; RustCrypto, which builds
  for WASM). Every blob and metadata record gets a random 192-bit nonce. The
  associated data binds the vault id, `file_id`, `version_id`, the content
  mode, and the chunk index, so the server cannot move a blob or metadata
  record to another file, version, or position unnoticed.
- Padding: plaintext is padded before encryption (a length prefix and
  zeros, checked to be canonical on decrypt) so the ciphertext length falls
  in a bucket: multiples of 4 KiB for notes and metadata records, and powers
  of two above 64 KiB for attachments. Tests cover 0, 1, 4095, 4096, and 4097
  bytes and confirm that metadata sizes are bucketed too.
- After decrypting, a client checks the plaintext revision against the
  metadata record before writing anything.
- What the server still learns: the number of files and versions, bucketed
  sizes, timing, groups, and which device wrote what.
- Devices and keys (OPEN-4), first version: the first device creates the
  vault and shows a recovery key (24 words). Adding a device needs a pairing
  code from an existing device or the recovery key; the server only sees
  device tokens. Revoking a device revokes its token; rotating the vault key
  re-encrypts the head versions and is a later step. Losing all devices and
  the recovery key loses the vault, by design, and the UI says so when it
  shows the key.
- On the web, the vault key is stored in IndexedDB wrapped by a
  non-extractable WebCrypto key and unwrapped into WASM memory for the
  session. This protects against reading the stored bytes alone, not against
  code running in the page or a copied browser profile; an optional
  passphrase lock (key wrapped with Argon2id) is for shared computers.
- Unencrypted vaults (explicit opt-out) use the same protocol with a null
  cipher, so the server can later offer web access without a key.

## Clients by platform

- **Linux and Windows desktop.** The sync client runs in the Tauri process.
  Windows has no directory fsync and different rename semantics
  (`ReplaceFileW`, `MoveFileExW` with write-through), and paths are limited
  (case-insensitive names, reserved names, 260 characters without the long
  path prefix). Windows gets its own durable-write tests, and its power-loss
  guarantees are not claimed to equal Linux's until they are tested.
- **Android.** Tauri mobile, same Rust client, a managed vault in app
  storage. Sync runs in the foreground and catches up at start and resume;
  no WorkManager job or foreground service in the prototype.
- **Web.** The core and `pkm-sync` compiled to WASM; the replica in OPFS;
  keys as above. Sync runs while a tab is open; quota and eviction errors
  reuse the `storage_full` handling. Built (December 6): `crates/pkm-sync-web`
  (wasm-bindgen) runs the same engine and API code as native clients; the
  page supplies a host object (`apps/web/src/sync.ts`) with the OPFS
  replica, a state folder in OPFS outside the vault (`rust-pkm-sync/`), and
  `fetch`, and schedules rounds like the native `SyncService`; the engine
  itself runs in a dedicated worker (`apps/web/src/sync-worker.ts`), so
  hashing, encryption, and merging never block the page (debounce,
  long poll, interval, backoff). Writes are revision-checked under the same
  Web Locks as editor saves. One tab per browser syncs a vault (a Web
  Lock); other tabs send it their writes over a BroadcastChannel and take
  over when it closes. A rename writes the new path before removing
  the old one, so an interrupted rename can leave both, never neither.
  Limits for now: OPFS only (the IndexedDB fallback cannot sync), rounds
  reuse revisions while a file's size and modification time stay the
  same, the settings are
  typed into a provisional panel, the server needs a certificate the
  browser trusts and the app's origin in `PKM_SYNC_ALLOWED_ORIGINS`, and
  the token and key live in the browser's storage for the origin. The
  built app carries a strict Content Security Policy (`apps/web/vite.config.ts`:
  only its own scripts and WebAssembly, connections only to its origin,
  HTTPS, and loopback); hosts should also send `frame-ancestors 'none'`.

## Order of work

1. `pkm-sync`: protocol types, the encryption envelope with padding, and the
   client-side merge rules, with property tests (round trip, tampered
   ciphertext and swapped associated data refused, padding buckets, merge
   of the cases below).
2. `pkm-sync-server` with SQLite and blobs; integration tests for
   compare-and-swap, groups, idempotent pushes, `/heads`, paging that never
   splits a group, SSE, and restart.
3. The client: outgoing queue, push and pull, merge, conflict copies, path
   collisions; two clients and one server in one test process, then as
   separate processes on synthetic vaults, with named crash points as in
   `crash_mcp.py`.
4. `pkm-mcp` embedding the client, desktop integration (status and conflict
   list), then web and Android.
5. Latency check: a small edit visible on the second client within two
   seconds, locally and between the X13 and the NAS.

## Failure modes to test, in order

From Iris's review; each becomes a test or a harness scenario.

1. Server process kill and power loss between blob write, version insert,
   and response: SQLite WAL and fsync, orphan blob collection, idempotent
   replay, no version visible before its blobs.
2. Partial and resumed uploads, a wrong hash, disk full, concurrent uploads
   of one blob, a client that dies mid-upload.
3. Compare-and-swap under real concurrency: two clients editing one note, a
   lost response then a replay, a merge retry that never converges (bounded,
   then a conflict copy).
4. Sleep and resume and network changes during push and pull; the queue
   replays without duplicates; half-open connections are not trusted.
5. Clock skew of days in both directions changes nothing.
5a. The server restored from an older backup, or losing acknowledged
   writes to a disk that ignores flushes (see below).
6. Caddy and SSE: buffering, compression, idle timeouts, HTTP/2, proxy
   restart, reconnect storms, long-poll fallback, a slow client.
7. Path collisions and platform path rules: daily notes, case-only and
   NFC/NFD differences, long Windows paths, a rename while a note is open.
8. External edits: watcher misses across sleep, temporary-file-and-rename
   editors, Obsidian workspace files, the client's own writes, mtime then
   revision.
9. Merge correctness: BOM, CRLF, no final newline, frontmatter edited on both
   sides, binary attachments (never merged: conflict copy), large notes, a
   conflict copy name that is already taken.
10. Browser and Android lifecycle: OPFS quota, IndexedDB eviction, a tab
    closed during upload, Android process kill, doze, storage full.
11. Authentication and recovery: a token revoked during sync, pairing with
    the wrong key, recovery from the 24 words, no tokens in logs, Host and
    Origin checks behind Caddy, vault id enumeration.
12. Backup and restore of the database and blobs as one consistent snapshot.

## Changes after review

Iris reviewed the first draft on December 6 and these changes follow her
review: blob ids are ciphertext hashes the server can verify (the HMAC names
could not be checked, leaked content equality, and contradicted the
per-version binding), with no deduplication; `GET /heads` bootstraps new
devices; tombstones are kept, and late edits to deleted files become conflict
copies; operation groups make moves and batches atomic; versions have an
explicit content mode; collisions are ordered by creation sequence and
renamed on apply, with case and NFC folding, and tombstones do not reserve
paths; open drafts are never overwritten; one process owns a replica, and
`pkm-mcp` embeds the sync client instead of sharing the replica with a
separate daemon; SSE behind Caddy has explicit settings and reconnects
always read `/changes`; web keys are wrapped, not non-extractable; padding
covers metadata and uses larger buckets for attachments; no template special
case and no Android background job in the prototype.

## Server restored from a backup

Added on December 6. A server restored from an older backup, or one whose
disk lost acknowledged writes, has a shorter or different history than its
devices saw. Sequences alone cannot show this once other devices push
again, so every pull names the newest version the client knows the server
stored (`at` and `at_seq`). That includes the client's own accepted
pushes: the December 6 power-cut run on the X13 showed a server losing
pushes it had just acknowledged to a client that was killed before pulling
anything after them, which then believed it was in sync while the other
device never got its edits (test `a_lost_acknowledged_push_is_sent_again`). On `rewound`, the client rebuilds its state from the heads. A head whose
bytes this device has synced before is an older state of the note: the
file is set back to it and the local bytes are pushed as an edit when they
differ. Any other head is news from another device (for example the
newer copy that device sent again after its own rewind) and is applied like
any remote version: merged into local edits, or taken when there are none.
Pushing local bytes over every head, as the first version did, let a device
that had only pulled a note send its older copy over the author's newer one
(the second X13 power-cut run lost appended lines this way; test
`after_a_rewind_appended_lines_are_neither_lost_nor_doubled`, both orders).
When this device pushed the lost version itself and the head is news, its
bytes are also kept as a conflict copy, never dropped. `merge3` keeps only
the longer of two line insertions when one starts with the whole other; files the server lost are sent again as
new files, and when another device has already sent the same path, it is
merged with the bytes this device last synced as the base instead of
becoming a duplicate. A second rewind within one sync is an error. The
outbox is dropped, since the next scan prepares everything again. Test:
`a_server_restored_from_an_older_backup_gets_back_what_it_lost` (an edit, a
new note, a rename, and a delete after the backup; the other device edits
the new note before the first device returns; both converge without
conflict copies and a new device receives the same vault).

## Attachments

Added on December 6. Sync carries every regular file outside hidden
folders, not only notes: images, PDFs, notes that are not UTF-8, any other
file. Files and folders whose names start with a dot (`.obsidian`, staging
files) and symbolic links are never synced. A file's revision is the
SHA-256 of its bytes. A UTF-8 note is still replaced through the note edit
path; any other file is staged next to it, synced, checked against the
revision again, renamed over it, and the directory synced. New files are
staged under a hidden name and renamed without replacing (`RENAME_NOREPLACE`,
also on Android, where hard links are denied). Content larger than one blob
travels as several chunks. Only UTF-8 text is merged; an attachment edited
on two devices keeps a conflict copy with its extension (`Name (conflict,
Device, date).png`). A scan reads only files whose stamp changed since the
last scan in the same process: size and modification time, and on Unix the
inode and change time, which ordinary tools cannot set back (Windows has
size and modification time only). A file that changes while it is read is
read again next time. Not yet: a size limit (every file is held in memory
while it is synced).

## Size limit

Added on December 6. Each device has a size limit for the files it sends,
100 MiB by default (`max_file_mb` in the settings file, `--max-file-mb` for
`pkm-sync-client`; 0 turns it off). A file over the limit is never read or
sent; `sync_status` (`too_large`), the client report (`skipped`), and the
desktop sync panel list it. A file that was synced and then grew past the
limit is not deleted elsewhere: the other devices keep its last synced
version. When another device sends a version of a path that a large local
file holds, that version is written next to it as a conflict copy, so
nothing is overwritten and sync does not stall. Back under the limit, the
file syncs as an ordinary edit. The limit applies to sending only:
downloads are not limited. A server-side limit and quotas come with hosted
sync.

## Sync inside pkm-mcp

Designed on December 6 with Iris's review and built the same day
(`pkm_sync_native::SyncService`, checked by `scripts/sync_mcp.py`). The
settings file looks like

```json
{"server": "https://sync.example.internal", "vault_id": "…", "device": "nas",
 "token_file": "nas.token", "key_file": "vault.key", "state": "nas.sync",
 "ca_file": "ca.pem"}
```

with paths relative to its folder; it, the token file, and the key file
must be private (mode 0600). `ca_file` is optional: with it, HTTPS trusts
only those certificate authorities (a self-hosted server with a private
CA, such as Caddy's internal one); without it, the public web roots.
`pkm-sync-client` takes the same as `--ca-file`. `pkm-sync-server
add-device VAULT NAME --token-file FILE` writes the device token to a new
private file instead of printing it.

- `pkm-mcp VAULT --allow-write --sync FILE` (and `pkm-desktop` with the same
  flags; since December 7 `--sync` requires `--allow-write`, because pulling
  writes into the vault) makes the process the owner of the vault's
  replica. `FILE` (mode 0600) names the server URL, vault id, device name,
  token file, key file, and state directory. One owner per replica: the
  process takes an exclusive lock on the state directory, and a second
  process fails to start with sync (Hermes may start several stdio
  processes; the HTTP server is the natural owner).
- Sync is independent of `--allow-write`, which governs only what agents
  may do. A replica that pulled but never pushed would diverge as soon as
  the vault is edited outside the core, so the owner always pushes local
  changes. (Iris suggested pull-only without `--allow-write`. Decided on
  December 6 with the user: always push; nothing edits the NAS vault
  directly today, but pushing is the safer default if that changes.)
- A sync thread runs a round at start (in the background: tools serve the
  local replica at once), about 0.5 s after an MCP write, on each server
  event (long poll first, SSE later), and every 30 s for external edits.
  Transport errors back off from 1 s to 60 s; state or envelope errors stop
  the thread and MCP keeps serving.
- Agents learn about sync through `sync_status` (state, server sequence,
  last success, pending push, last error, backoff, rewound, recent conflict
  paths), a `list_sync_conflicts` tool, a compact `sync` field in write
  results (pending, state, recent conflicts), and the server instructions.
  MCP notifications are for operators only; they do not reach the model
  reliably. Writes are never blocked by sync: the stale-revision conflict
  stays the gate; a result warns when the write is only local, loudly when
  sync stopped or the server rewound.
- Folder scopes are an MCP boundary, not a filesystem one: a replica holds
  every note. The NAS endpoint is trusted. Keys and tokens never appear in
  `sync_status`, errors, or logs.
- Audit: each applied remote version is audited with kind `sync` so the log
  shows what sync changed; the log grows with every pull, which is
  acceptable for the prototype.
- Behind Caddy, verify long poll first, then SSE (`flush_interval -1`, no
  compression for `text/event-stream`, timeouts above 25 s, reconnect via
  `/changes`).

