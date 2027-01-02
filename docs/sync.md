# Sync design

Status: revised December 6, 2026, after Iris's review of the first draft.
It refines section 14 of the design draft into something
we can build and test step by step. Nothing here is implemented except the
three-way merge (`pkm_core::merge`). Changes from the first draft are listed
at the end.

## Goals and limits

- One vault on several devices: Linux and Windows desktop, Android, web, and
  the server host endpoint that Hermes uses through MCP. A small saved edit shows up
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
that overlaps (`Merge::Conflict`), pends as a **pending-conflict record**, published sealed to the server (`GET`/`POST`/`DELETE /v1/vaults/{vault}/conflicts`) so every device lists and can resolve the same record and a resolution clears it everywhere (December 2026)
(step 2 of `docs/sync-auto-merge.md`): the client keeps its queued bytes in
history (the base store and the server hold both versions), takes the
server's version into the vault, and reports the conflict in the UI and
through MCP. No copy file is ever written. A rename racing an edit lands
clean at the new name with the edit (step 3); a rename racing a rename
settles on the smaller device name, the other name staying in history.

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
- An edit concurrent with a delete wins: the file stays at its path and
  the next scan pushes it as a new version; the delete stays in history
  (step 2).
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
  bases) are stored once per revision, and dropped after a sync that nothing
  needs them for any more (next section),
- the outgoing queue: local changes not yet accepted, each with its parent
  version and group. Entries are sealed like batch journals (`format`,
  `sha256`) and written with the same durable-write rules, including
  `sync_failed`.

### Which merge bases stay

A sync ends by removing the texts in `bases/` that nothing refers to. It keeps
those of the last synced version of every file, of pushes still waiting for an
answer, of open conflicts (both sides and their base), of answers on their way,
and of the sides of the last 32 conflicts settled in each file. Only texts that were
there when the sync began are looked at, both the state in memory and the
one on disk must have no use for them, and an error in listing or removing
leaves them.

Of a removed text its revision stays (16 bytes, in `seen/`). When a server is
restored from an old backup, that is how a device tells "the server went back"
from "somebody wrote this"; the text is then fetched from the server again. This
list is not bounded: about 58 KB for an hour of saving every second.

### One owner per replica

Exactly one process owns a replica's sync state, enforced with a lock file in
the state directory. Every other writer goes through that owner:

- **Desktop, Android, web.** The app process owns the replica; its core
  writes notify the sync client with the new revision.
- **server host endpoint for Hermes.** `pkm-mcp --http` embeds the sync client: one
  process runs the sync loop and serves MCP, so tool calls always see the
  current replica and MCP writes enter the outgoing queue at once. `pkm-mcp`
  over stdio catches up at start and before read tools (bounded), and pushes
  after each write; an explicit `sync_now` tool covers idle sessions. The server host
  endpoint holds the vault key, so it is a trusted endpoint that the user
  authorizes explicitly: a compromised server host exposes plaintext, while the sync
  server still sees only ciphertext, and MCP's folder scopes and audit remain
  the access boundary for agents.

### Pulled versions and open editors

A pulled version is written into the replica through the core's normal
revision-checked write, with the replica's current revision as the expected
one, exactly like an external edit. An open draft in an editor is never
touched: its save is rejected with the current revision, as today, and the
editor offers to merge the draft with `merge3` (base: the revision the draft
started from), or to resolve it against the shown version like any pending
conflict.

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
  - `GET  /heads?after=SEQ&limit=N` returns heads in sequence order (at most
    200 by default, 500 at most), `more` when others follow, and the vault
    sequence when the page was read: the starting point for a new device.
    The client reads every page and keeps the newest version of each file: one
    written meanwhile comes again on a later page, so the result is the vault
    exactly at the last page's sequence. It is read after the signed
    checkpoints: another device's save in between is then newer than they are
    and not mistaken for a server that holds versions back (December 30). A
    server set back to a backup between two pages is read from the start. One
    response used to carry every head and stopped at the 8 MiB response cap,
    about 1,500 files (December 9).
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

## Vault-key rotation (server path)

Status: design, protocol/storage part 1, device wrapping-key registration,
the server-path rotation job, and its desktop trigger, December 8, 2026. The
job is in `pkm-sync-native::rotation`; old-blob GC, the recovery wrap, pruning,
rate limiting, and web multi-epoch loading remain part 2b.

The mesh deliberately needs no vault-key rotation (`docs/p2p.md`, **Removal
without key rotation**). The server path is different: the server stores
ciphertext for devices that may no longer be members, so removing a device must
make future ciphertext unreadable to it. This section defines key epochs for
that path. It does not change mesh membership or the mesh's signed log.

### Epochs

- A **key epoch** is a 128-bit identifier, written as 32 lowercase hex digits.
  Epoch `0000…0000` is the initial epoch of a vault before its first
  rotation. A new epoch is a random 128-bit candidate; it is not a counter and
  no clock is involved in choosing or ordering it.
- Every `Version` carries `key_epoch`. A version's metadata record and every
  blob it names are sealed under that epoch's key. A blob's associated data
  binds the epoch as well as the vault, file, version, and chunk, so a blob
  cannot be moved between epochs.
- `Source` (the earlier version whose chunks back an inherited rename) carries
  its own `key_epoch`, because a rename can inherit content encrypted under an
  older epoch.
- A vault has a **current epoch** and a chain of canonical epochs. The initial
  epoch is the root. A client holds a `KeyRing`: all epoch keys it has been
  given, plus the current epoch for new writes. It can open any version whose
  epoch is in the ring.
- A new device receives the whole keyring in its pairing envelope (the
  existing per-device sealed envelope becomes version 2). It can read history
  under old epochs and the current epoch, but it cannot read an epoch that did
  not wrap a key to it. This is also how a device that joins after a rotation
  can read history without receiving a key it was not approved for.

### Publishing an epoch

The new key is generated on a remaining device that holds the current epoch.
It is never sent to the server in plaintext.

1. The rotating device generates a random 32-byte epoch key and a random
   128-bit candidate epoch id.
2. For every remaining device, it wraps the epoch key to that device's
   long-term wrapping public key. The wrapping is an X25519
   ephemeral-static exchange, HKDF-SHA-256 with a distinct info label, and
   XChaCha20-Poly1305; the server stores only the opaque sealed bytes. The
   existing pairing exchange registers the device public key and delivers the
   initial keyring. A device that predates wrapping keys must re-pair before it
   can receive a rotated epoch.
3. The rotating device also wraps the epoch key to the recovery public key, so
   the recovery kit can read a vault after all ordinary devices are lost. The
   recovery public key is derived from the kit seed and stored with the vault's
   public metadata; the private half never leaves the kit. This design keeps the
   recovery kit useful after rotation instead of tying it to the legacy key.
4. It calls `POST /v1/vaults/{vault}/epochs` with
   `{epoch, parent, wraps}`. The server validates that the caller is a member,
   that `parent` is canonical (or the legacy root), and that `wraps` contains
   exactly one device wrap for every active device, plus at most one recovery
   wrap. The transaction writes the epoch and all wraps together; a retry of
   the same epoch id is idempotent and must carry the same wraps.
5. `GET /v1/vaults/{vault}/epochs` returns canonical epochs and, for the calling
   device, its own wrap. A device with no wrap for an epoch sees the epoch id
   but no key; it cannot fetch that epoch's blobs.

The server never unwraps a key and never re-encrypts content.

### Device wrapping keys and registration (part 2a slice)

A native replica keeps an X25519 wrapping secret in its private sync state,
`wrapping.key` (0600, created once; the public half is derived, never stored).
Its public half is registered at `/v1/vaults/{vault}/devices/self/wrapping-key`
with `PUT {"public": "<64 hex>"}`. The server stores the public value on the
active device row (`devices.wrapping_public`); it is not a secret and is
returned only to server code, not in the device list. Registration is
idempotent and a revoked device gets the usual 404.

The native join path generates this X25519 key before the join request and
advertises its public half in the pairing body. The member stores that value
with the approval, so the server has the new device's wrapping public key from
the moment the device exists. `ServerCredentials` carries the private half back
to the app; the desktop saves it to `server/wrapping.key` before starting the
sync service. The sync service and `pkm-sync-client` register the same public
key before their first round, which is idempotent.

On every sync the client fetches `GET /v1/vaults/{vault}/epochs` and opens each
epoch that has a wrap for this device. It starts with the server content key at
the initial epoch, inserts every opened epoch key, and makes the last one the
current epoch for new writes. A device with no wrap for a later epoch keeps the
keys it had and can read history under them; it cannot read the new epoch. A
wrap that is not for the device, the wrong epoch, or damaged bytes is an
envelope error, not a silent skip.

The server never sees a wrapping private key and never unwraps an epoch.
Registering an existing device on its next sync is enough for the current
no-compatibility rule: devices re-pair if they need a new envelope.

### Concurrent publishes and the tie-break

Two remaining devices can start at the same time. Both generate different epoch
ids and both may publish under the same parent. The server settles this inside
one transaction:

- candidates for one parent are ordered by their 128-bit epoch id,
  lexicographically; the lowest id is canonical;
- a lower late candidate replaces a higher canonical candidate if no version
  has yet been written under the higher one; an epoch is published before any
  head is written, so the normal rotation order makes this safe;
- a higher late candidate receives `lost` with the canonical id and must not
  write under its key; its generated key and any uploaded ciphertext are
  discarded and garbage-collected;
- the same epoch id with different wraps is invalid, never silently merged.

No clock, device name, arrival order, or server time decides the winner. A
crash after the publish leaves the epoch canonical; restarting the same client
retries the same id and resumes. A crash after a head was written under the
winner is resumed by part 2, which compares the head's epoch and parent rather
than guessing. Tests in part 1 cover the tie, a reverse-order publish, and a
reopen-and-retry.

### Head re-encryption and retirement

Part 2 performs the actual move:

1. For each file, read the current head under its old epoch. Write a new head
   version with the same path, parent, and bytes, sealed under the new epoch.
   `parent` is the old head, so history is preserved and compare-and-swap still
   rejects a concurrent edit. A concurrent edit wins normally and is re-read by
   the rotation job.
2. Keep old blobs and old versions until every new head is durable. A crash
   after some heads is harmless: on resume, a head already under the new epoch
   is skipped; a head still under the old epoch is retried from its current
   parent. The job is idempotent by `(file_id, head_version, epoch)`.
3. Re-encrypt only heads. Historical versions stay under their original epochs
   and remain readable by any member whose keyring contains those epochs. The
   recovery kit can read them if it has the old epoch wraps.
4. Once every new head is durable and the server's head set has no old-epoch
   head, the old epoch key may be retired from new pairing envelopes. Old
   blobs can be garbage-collected only under the existing retention rules for
   history and rewinds; the old versions must remain readable while history
   keeps them. An epoch is never deleted while any version referencing it is
   retained.
5. The server records the completed epoch but learns no key. The client UI
   shows “key rotation complete” only after the head check passes; until then
   it shows “rotation pending” and continues to serve the old epoch.

### Retention and garbage collection after rotation

The server currently keeps **every version row forever**: about 180 MB for an
hour of typing in a 50 KB note, at one push a second. Accepted for now (user,
December 25, 2026). That is deliberate:
`/changes` compares a client's `at_seq` and `at` against the version stored at
that sequence, and reports `rewound` when it cannot find it; `with_sources`
also walks a version's parent chain to resolve `Inherit` content. Conflict
copies are ordinary versions, and a rewind rebuilds from the heads. Deleting a
version row to reclaim space would therefore either break history or make a
client rebuild for no reason. Automatic history pruning is not part of this
slice; a future explicit retention feature would need its own user-facing
decision.

For garbage collection, a **retained version** is every row in `versions`,
including parent and `Source` ancestor versions (and any legacy conflict
copy a file still is). Every chunk id in
its `Content::Chunks` and every id in its resolved `Source` is protected. The
old head version created by a rotation is retained, so its old-epoch blob is
protected too: moving a head to a new epoch does not by itself make the old
blob collectible.

A **collectible blob** must satisfy all of these:

1. The request names the current canonical epoch, every current head is under
   that epoch, and the rotation job has reported done.
2. The blob's `key_epoch` is not the current canonical epoch (initial-epoch
   and displaced-epoch blobs are candidates; current-epoch orphans wait).
3. No retained version or `Source` names the blob. The check runs in one
   SQLite transaction over the complete retained set, so a blob referenced by
   any version is never removed.
4. The blob is older than a grace period (one hour in the server default).
   Uploads and version inserts are separate requests: a concurrent push may
   upload a blob before its version commits. The grace period, plus rechecking
   under the database lock, keeps that push safe. A blob younger than the
   grace period is left for a later collection.

Epoch rows, `epoch_wraps`, and recovery wraps are retained with their versions.
An epoch is never dropped while a retained version or a retained `Source`
references it. Keyring pruning is therefore a no-op for now: a device may drop
an old epoch key only after every version and source under that epoch has been
removed, which cannot happen under the rule above. The recovery wrap for an
epoch is removed last, only when no version under it remains; old epochs stay
recoverable for the same reason.

This is conservative on purpose. It reclaims orphaned or abandoned ciphertext
(for example a blob uploaded by a rotation that lost its epoch race) but does
not reclaim the old head blobs that history still references. Reducing that
storage requires a separate, explicit history-retention decision: keep all
versions forever (current), keep a time window, or keep a count per file. Those
options change history, conflict, and rewind guarantees and are left for the
user.

### Rotation pending and availability

If no remaining device is online, no one can generate and wrap a new epoch.
The removed device's token is still revoked immediately, so it cannot fetch
new ciphertext; however, the old key remains valid for old blobs it already
holds, and future head replication cannot be protected until a remaining device
completes rotation. The vault therefore shows **rotation pending** and does not
claim the removal guarantee yet. A web session ended while the phone is offline
has the same state. The server must never claim an epoch was retired just
because it accepted a publish; only the head check above does.

Daily web sessions and frequent device changes are batched: the server allows
only one in-flight rotation per vault and enforces a five-minute quiet interval
between publishes. A second request while the canonical epoch has no version
yet, or while any head is still on an older epoch, is refused with HTTP 429 and
the code `epoch_rate_limited` (plus `Retry-After`); the desktop service treats it
as a retryable transport error and backs off. If several removals or session
ends arrive together, one rotation covers all of them. A rate-limited request
stays pending and is retried; it does not silently skip rotation. The limit is a
denial-of-service guard, not an excuse to rotate per tab.

Built (December 9): `GET /epochs` carries `rotation_due` while an ended
device (removed, or a web session past its lease) still holds the current
canonical epoch key: at the root epoch any ended device, later one with a
wrap in the tip epoch. The native sync service then starts one rotation,
at least 5 minutes after the previous one and at most 5 a day.

### Approval wraps every epoch (December 9)

A device approved after a rotation needs every stored epoch key, or it cannot
read what was written since. The approval (`POST /v1/pairing/{slot}/approve`)
therefore carries `wraps: [{epoch, sealed}]`, one per canonical epoch, sealed
by the approving device to the joiner's wrapping key, and the server refuses
an approval that misses one (`invalid_wraps`); the wraps are stored in the
same transaction as the device. An approving device without a wrapping key
refuses with `missing_epoch_key`.

### Web sessions (December 9)

A web session ([web server mode](web-server-mode.md)) is a server-path device
with `kind: "web-session"`, a lease of at most 8 hours (`expires_at`), and an
optional `read_only` flag, created by the normal approval with `kind`,
`lease_seconds`, and `read_only`. Past its lease every call answers
`401 session_expired`, and long polls and the event stream end at the lease.
It may not administer the vault (`403 forbidden_for_session` for pairing,
the device list, removing another device, publishing an epoch, and listing
wrapping keys); a read-only session may not push or upload (`403 read_only`).
`DELETE /devices/self` ends it. The joiner learns its device id, lease,
read-only flag, and an optional bootstrap blob of at most 4 KiB from the
`SessionGrant` inside the sealed pairing envelope.

### What the server learns

The server already sees file counts, bucketed sizes, version counts, device
ids, and request timing. Rotation adds: the number of epochs, which device
published each, how many wrapped keys, wrap sizes (padded to a coarse bucket),
when a device fetched its wraps, and when heads were re-encrypted. It does not
learn epoch keys, note text, paths, or the recovery seed. The number and timing
of rotations can correlate with device removals and work sessions; the UI and
guide should state that metadata remains visible.

### Recovery kit and history

- The kit's legacy derived server key remains the epoch-root key for vaults
  created before this design. New epochs also wrap to the kit's recovery public
  key, so a future recovery can read every retained epoch.
- A fresh recovery file is not required for every rotation; the same kit wraps
  each new epoch. If the kit is lost, the remaining devices still hold their
  current epoch keys, but recovery of an old epoch after all devices are lost
  is impossible. The UI keeps the existing warning.
- History and rewinds expose old versions under old epochs. A member can read
  them only with the old epoch key; a newly paired device receives old epoch
  wraps in its v2 pairing envelope (or fetches them before reading history). A
  removed device that already copied old blobs can still read those copies; no
  rotation can erase that. It cannot fetch them again, and it cannot read any
  epoch wrapped without it.
- A server restored from an older backup may have a different epoch chain. The
  existing rewind path rebuilds from heads; the client must verify that each
  head's epoch is in its keyring and stop with a clear “missing epoch key”
  error rather than writing. Epoch rows and wraps are part of the same backup
  snapshot as versions and blobs.

### Recovery kit after rotation

The kit remains the recovery authority after any number of rotations. A
separate, domain-separated X25519 wrapping key is derived from the kit seed
(label `pkm-sync recovery wrap key 1`); only its public half is stored with the
vault's server metadata at first setup. The private half is never stored.

Every published epoch now carries one additional opaque `recovery` wrap: the
new epoch key sealed to that recovery public key, bound to the epoch id. The
server stores the public key and the base64 wrap as opaque bytes, returns the
wrap with the canonical epoch list to an authenticated device, and never
learns the epoch key or the kit. The rotating device needs only the stored
public key, so a device that does not have the words can still complete a
rotation.

A fresh device with the 24 words derives the recovery private key, unwraps the
recovery wrap for every canonical epoch, and builds the same `KeyRing` as a
normal member. It still needs an authenticated server token to fetch the
wraps and blobs; the kit recovers the data key, not server authentication. The
restore test starts with the words, a fresh token, and an empty state folder.

Threat notes:

- The kit is the user's ultimate authority. A removed device that kept the
  words can derive the recovery key and read future epochs; revoking a device
  cannot revoke the owner's kit. This is intentional, and the existing warning
  to keep the kit private still applies. If the kit itself may have leaked,
  create a new kit and re-key the vault; that is a separate operation.
- A lost kit means the remaining devices still hold their current epoch keys,
  but recovery of the vault after every device is lost is impossible.
- The server sees the recovery public key, the number and sizes of recovery
  wraps, and when epochs were published. It sees no key material, note text,
  or paths.
- Old epochs stay readable through the kit as long as their wraps remain on
  the server. Old-blob collection and wrap pruning are separate 2b work and
  must not remove a recovery wrap while any epoch it protects is still needed.

### Mesh vaults that also use the server

This section is about the server's own vaults and their epochs. The mailbox that
"Also use my server" turns on is something else: it holds sealed mesh changes, no
vault and no epoch ([p2p.md](p2p.md), "The user's own server as a mailbox").

Mesh membership and server epochs are independent. A mesh-only vault has no
server content key and no rotation. A bridge that runs both uses the mesh's
existing membership rules for mesh peers and the epoch rules here for the
server replica. Removing a device from the mesh alone does not rotate the
server key; removing its server token does. Removing a device that has both
roles should do both, and both must finish before the UI says “removed”. An
epoch never appears in the mesh's signed log, and mesh peers never need the
server epoch key.

### Part 1 scope

Part 1 adds the epoch and wrapped-key types, the server tables and publish/list
endpoints, epoch-aware blob access, and client keyrings with version/blob
opening under any held epoch. It does not re-encrypt heads, generate wraps in
the UI, or retire keys. Its tests are:

- a member with a two-epoch keyring opens an old-epoch and a new-epoch version
  byte for byte; a member with only the old key cannot open the new one;
- an active-but-unwrapped device receives no new-epoch wrap and cannot fetch a
  new-epoch blob; a revoked token cannot authenticate at all;
- two publishes for one parent settle on the lowest epoch id, in either arrival
  order;
- a server restart between publish and retry returns the same epoch and wraps
  without duplicating them.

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
   seconds, locally and between the laptop and the server host.

## Failure modes to test, in order

From Iris's review; each becomes a test or a harness scenario.

1. Server process kill and power loss between blob write, version insert,
   and response: SQLite WAL and fsync, orphan blob collection, idempotent
   replay, no version visible before its blobs.
2. Partial and resumed uploads, a wrong hash, disk full, concurrent uploads
   of one blob, a client that dies mid-upload.
3. Compare-and-swap under real concurrency: two clients editing one note, a
   lost response then a replay, a merge retry that never converges (bounded,
   then a pending-conflict record).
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
   sides, binary attachments (never merged: pending binary record), large
   notes, a pending record whose path a large file holds.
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
pushes: the December 6 power-cut run on the laptop showed a server losing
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
(the second the laptop power-cut run lost appended lines this way; test
`after_a_rewind_appended_lines_are_neither_lost_nor_doubled`, both orders).
When this device pushed the lost version itself and the head is news, its
bytes also pend as a `no_base` record, never dropped. `merge3` keeps only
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

Added on December 6. Sync carries every regular file the shared exclude rule
allows, not only notes: images, PDFs, notes that are not UTF-8, any other
file, including files in hidden folders such as `.obsidian/`. Symbolic links
are never synced. A file's revision is the
SHA-256 of its bytes. A UTF-8 note is still replaced through the note edit
path; any other file is staged next to it, synced, checked against the
revision again, renamed over it, and the directory synced. New files are
staged under a hidden name and renamed without replacing (`RENAME_NOREPLACE`,
also on Android, where hard links are denied). Content larger than one blob
travels as several chunks. Only UTF-8 text is merged; an attachment edited
on two devices pends as a binary record, and answering keep-both writes
the other side as a numbered sibling (`Name (2).png`) at resolve time. A scan reads only files whose stamp changed since the
last scan in the same process: size and modification time, and on Unix the
inode and change time, which ordinary tools cannot set back (Windows has
size and modification time only). A file that changes while it is read is
read again next time. Not yet: a size limit (every file is held in memory
while it is synced).

## Exclusions

Since December 10, one rule in `pkm-sync` decides what syncs on server sync,
the mesh, and the web app: a path syncs unless it matches an exclude. The
defaults are `.git/`; `.DS_Store`, `Thumbs.db`, `desktop.ini`; Obsidian's
per-device files `.obsidian/workspace.json`, `.obsidian/workspace-mobile.json`
and `.obsidian/workspaces.json`; our own temporary names (`.pkm-staging-*`);
and editor temporaries (`*.tmp`, `~$*`). Obsidian settings, `.obsidian/plugins/`,
`.trash/` and `.frostflake/` all sync by default. Patterns are case and Unicode
folded like other paths; `*` matches any run of characters and `?` one; a
pattern with a slash is anchored at the vault root, one without a slash matches
any path component, and a trailing slash covers a folder and its contents. An
include always wins over an exclude. This default list is a proposal pending
confirmation.

A pattern may also look into a note: `#private` is a tag, with those below it
(`#private/letters`), `status: private` a property with that value (or one of a
list, or a link to it), and `private:` a property that is filled in. A canvas,
drawing or table goes by the properties kept beside it; a picture or another
file has none and goes by its path. A note such a pattern keeps here is no
deletion elsewhere, also when it is renamed on either side. What the others
write meanwhile waits, and is merged with what was written here once the note
syncs again. Earlier versions written while it was kept here are not shown to
other devices. A note that cannot be read stays here until it can. An app older than January 2, 2027 takes
such a pattern for a path and lets the note sync, so update every device first.

`.frostflake/this-device.json` (`{"hide": ["Medical/", "#medical"]}`) never
syncs and says what is not wanted on this one device, in the same patterns
(Settings → Sync, "Not on this device"; only where devices sync with each
other; sync through a server brings everything back first and empties the list).
`"away": true` in the same file notes that files were taken out. Do not delete
the file while it says so: the sync through a server would take them for deleted.
Such a file leaves the folder here and does not come back while the
rule is there. It is no deletion: the others keep it, and it is not listed
under Recently deleted. Nothing leaves before this device's log holds it, and
what was written only here stays until a session with another device has ended
well. The log of the sync, in the app's private folder, still holds these notes,
so that they are back at once when the rule goes. A file made here under the
name of a hidden one is another file: both are kept, and the app asks. This keeps notes out of sight
and out of search, and is no protection against somebody who reads the app's
own files.

Each vault can change the rule in `.frostflake/sync.json` (which itself always
syncs): `sync_obsidian`, `sync_obsidian_plugins` and `sync_trash` (all default
`true`) turn those folders on or off, `exclude` adds patterns and `include`
brings back excluded paths. Settings → Sync writes it. Turning a toggle off
leaves already-synced files where they are; it does not delete them on other
devices. A device applies a changed config on its next sync round, after it has
pulled that file. A path brought back with `include` needs a fresh edit to start
syncing: versions received while it was excluded are not replayed.

### Settings → Sync

The Sync page starts with the status and three choices: Frostflake sync
(planned), Mesh sync and Self-hosted; each opens its own page. Once sync is set
up it also shows three switches, "Sync Obsidian settings", "Sync Obsidian
plugins" and "Sync trash", all on by default, followed by two editable lists:
extra exclude patterns and extra include patterns, one to a line. The page reads the vault's `.frostflake/sync.json`; a missing file shows
the defaults, and the first change creates it. Keys this app does not know are
kept when the file is written. Hosts may only write paths under `.frostflake/`;
the write goes through the shared core's staged, revision-checked write, so a
config changed by another device is reported instead of overwritten.

## Size limit

Added on December 6. Each device has a size limit for the files it sends,
100 MiB by default (`max_file_mb` in the settings file, `--max-file-mb` for
`pkm-sync-client`; 0 turns it off). A file over the limit is never read or
sent; `sync_status` (`too_large`), the client report (`skipped`), and the
desktop sync panel list it. A file that was synced and then grew past the
limit is not deleted elsewhere: the other devices keep its last synced
version. When another device sends a version of a path that a large local
file holds, the incoming version pends as a conflict record (step 3): the
large bytes stay readable in place as the other side, nothing is
overwritten, no copy file is made, and sync does not stall. Answering
keep-shown replaces the large file with the shown bytes; shrinking the
file back under the limit syncs it again as an ordinary edit and clears
the record. The limit applies to sending only:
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

- `pkm-mcp VAULT --sync FILE` (and `pkm-desktop VAULT --allow-write --sync
  FILE`; not with `--read-only`, because pulling writes into the vault) makes the process the owner of the vault's
  replica. `FILE` (mode 0600) names the server URL, vault id, device name,
  token file, key file, and state directory. One owner per replica: the
  process takes an exclusive lock on the state directory, and a second
  process fails to start with sync (Hermes may start several stdio
  processes; the HTTP server is the natural owner).
- Sync is independent of the scopes and tools, which govern only what agents
  may do. A replica that pulled but never pushed would diverge as soon as
  the vault is edited outside the core, so the owner always pushes local
  changes. (Iris suggested pull-only without `--allow-write`. Decided on
  December 6 with the user: always push; nothing edits the server host vault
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
  every note. The server host endpoint is trusted. Keys and tokens never appear in
  `sync_status`, errors, or logs.
- Audit: each applied remote version is audited with kind `sync` so the log
  shows what sync changed; the log grows with every pull, which is
  acceptable for the prototype.
- Behind Caddy, verify long poll first, then SSE (`flush_interval -1`, no
  compression for `text/event-stream`, timeouts above 25 s, reconnect via
  `/changes`).

### Rotation job handover (part 2a remaining)

The endpoint, epoch storage, wrapping-key storage, per-device wrapping
registration, native pairing public keys, client keyring acquisition, and the
rotation job are in place (`pkm-sync-native::rotation`). The job generates one
epoch, wraps it for every active device, publishes `{epoch, parent, wraps}`,
and re-encrypts every head and its blobs under the new epoch. It persists a
checkpoint in `rotation.json` before and after each head, skips heads already
under the new epoch on resume, and marks the rotation complete only when a
re-read of the heads finds none on an old epoch. The desktop Remove command
calls the job in the background; `SyncService::start_with` resumes a pending
checkpoint, and failed runs retry with backoff. `SyncStatus` exposes
`key_rotation_pending` plus a `key_rotation` progress record without key
material. Rendering that progress is left to the UI pass.

Tests cover a removed device with no new-blob access, both remaining devices
reading old and new blobs, a resumed rotation with one epoch and all notes, a
concurrent A/B rotation settling on one epoch, and status/report text without
key material. The part 1 epoch tests cover the lowest-id tie, unwrapped access,
revocation, and reopen idempotence.

Tests to add on a synthetic vault with A, B, and C and the in-process server:
A removes C and the rotation completes; B reads old and new notes; C's token is
refused and old keys decrypt nothing written after rotation; a crash at each
checkpoint resumes to one epoch with no duplicate heads and no lost notes; every
note is byte-identical across the rotation; A and B racing converge on one epoch.
The part 1 epoch tests already cover the lowest-id tie, unwrapped access,
revocation, and reopen idempotence.

Rotation 2b now includes the recovery-kit wrap, web multi-epoch loading,
conservative orphan-blob collection, and epoch-publish rate limiting. Keyring
pruning remains intentionally disabled while retained versions and sources
reference old epochs; automatic history pruning is future work.
