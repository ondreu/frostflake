# oc-server-panics — panic paths and unbounded allocation in request handling

Scope: `crates/pkm-sync-server` (`api.rs`, `store.rs`, `main.rs`) and
`crates/pkm-mcp` (`main.rs`, `http.rs`, `mesh.rs`). Every `unwrap`/`expect`,
slice/array indexing, and arithmetic (length arithmetic, capacity
multiplication, casts) reachable from untrusted input was audited: request
bodies, headers, JSON/tool-call arguments, handshake/pairing payloads, frame
sizes. Each finding below names the file and line (pre-fix, on the branch base
`iris/oc-server-panics`), the severity, the exact bad input, the crash
scenario, and the fix (or the reason it is documented-only).

Conventions: **High** = an authenticated device (or pairing joiner) can hang,
crash, or OOM the shared server process. **Medium** = bounded but attacker-
amplified work/allocation, or a panic reachable only through a core invariant
violation. **Low** = defense-in-depth / hardening with no present-day trigger.

Line numbers are the pre-fix lines on this branch; fixed lines are noted
where the fix moved code.

---

## Fixed

### F1 — High — `with_sources` inherit-chase loop has no bound (hang)

- **Where:** `crates/pkm-sync-server/src/store.rs:2144` (pre-fix), now
  `store.rs:2220` (`fn with_sources`).
- **Bad input:** two stored versions whose `Inherit` parents point at each
  other (or a version whose parent is itself), then any
  `GET /heads`, `GET /changes`, or `GET /files/{file}/versions` that includes
  the head.
- **Scenario:** `push` requires a version's parent to be the current head, so
  a live client cannot create a cycle today — but the server is the authority
  that *reads* the chain, and a restored/crafted store (a buggy writer, a
  hand-edited backup, a future format change) makes every read loop forever
  inside `spawn_blocking`, holding a blocking-pool thread and the request.
  The loop is unbounded in depth and in repeats.
- **Fix:** the walk now keeps a `HashSet` of visited version ids (seeded with
  the starting version) and stops on a repeat; it also stops after
  `MAX_INHERIT_DEPTH` (1024) steps. A cyclic chain yields `source: None`
  instead of hanging.
- **Test:** `an_inherit_cycle_does_not_hang_heads`
  (`crates/pkm-sync-server/tests/store.rs:369`) stores an inherit self-loop
  directly in SQLite and asserts `heads` and `changes` return with no source.
  Before the fix the test hangs (the loop never terminates).

### F2 — High — unbounded blob read on the download path

- **Where:** `crates/pkm-sync-server/src/store.rs:1725` (pre-fix
  `fs::read(self.blob_path(vault, blob))` in `get_blob_for`), now
  `store.rs:1733`.
- **Bad input:** a blob file replaced or grown on disk past its recorded
  `size` (or past `MAX_BLOB`), then `GET /blobs/{blob}` for it.
- **Scenario:** `put_blob_for` bounds uploads to `MAX_BLOB` (4 MiB), but the
  read side trusted the filesystem: `fs::read` allocates the whole file, so a
  grown file (disk fault, local attacker, partial restore) OOMs the server on
  a single authenticated GET. Unlike the upload path, the read path checked
  neither the recorded size nor the hash.
- **Fix:** the read is bounded by the recorded size (`File::take(limit + 1)`),
  the size must be ≤ `MAX_BLOB`, and the bytes must hash to the blob id;
  otherwise `BadBlob`. `limit + 1` cannot overflow: `limit ≤ MAX_BLOB`.
- **Test:** `a_grown_blob_file_is_refused` (`tests/store.rs:453`) overwrites
  the blob file with 1 MiB and asserts `BadBlob`. Before the fix it returned
  the grown bytes.

### F3 — Medium — push accepts unbounded metadata and chunk lists

- **Where:** `crates/pkm-sync-server/src/store.rs:1778` (`push`) delegating to
  `pkm_sync::Push::validate` (`crates/pkm-sync/src/protocol.rs:244`), which
  bound version count (64) but not per-version metadata size or chunk count.
  Now `store.rs:1826` (`push`) checks before the epoch/blob work.
- **Bad input:** `POST /versions` with one version whose `metadata` base64
  decodes to megabytes of junk, or whose `Content::Chunks.blobs` lists
  ~250k ids (the most that fits the 1 MiB JSON cap).
- **Scenario:** the server base64-decodes the metadata in `validate`, stores
  the version body verbatim, and later serves it inside `heads`/`changes`
  pages and `with_sources` ancestor walks — amplifying one 1 MiB request into
  repeated multi-megabyte storage, JSON re-serialization, and page reads for
  every device. A real metadata record is a few hundred bytes; a real chunk
  list is one id per ~4 MiB of file.
- **Fix:** `push` now refuses (a) metadata whose encoded length exceeds
  `MAX_METADATA * 4 / 3 + 16` or whose decoded length exceeds
  `MAX_METADATA` (64 KiB), and (b) chunk lists over `MAX_CHUNKS` (1M ids,
  i.e. multi-terabyte files). Refusals are `PushResult::Invalid`, matching
  `validate`'s other rejections.
- **Tests:** `oversized_metadata_and_chunk_lists_are_refused`
  (`tests/store.rs:428`) sends both bad inputs and asserts `Invalid` and an
  unchanged sequence. Before the fix both were accepted into the store
  (the metadata case stored; the chunk case reported `MissingBlobs` only
  after a per-blob scan).

### F4 — Medium — epoch wraps unbounded in count and sealed size

- **Where:** `crates/pkm-sync-server/src/store.rs:885` (`approve_pairing`,
  pre-fix) and `store.rs:1011` (`publish_epoch_inner`, pre-fix). Now
  `store.rs:904` and `store.rs:1035`.
- **Bad input:** `POST /v1/pairing/{slot}/approve` or
  `POST /epochs` with ~1000 wraps (the most that fits the body cap), each
  with an 8 KiB sealed key.
- **Scenario:** each wrap is base64-decoded before any other check, and the
  publish path additionally builds a `BTreeSet` of devices and compares
  against the active device list. One request could force ~1000 decodes and
  set insertions; more importantly there was no stated bound tying the count
  to anything (a vault's device count is the real bound, but the server
  checked it only after decoding every wrap).
- **Fix:** both paths now refuse `wraps.len() > MAX_WRAPS` (1024) up front,
  and refuse any sealed string longer than `MAX_SEALED_CHARS` (16 KiB of
  base64 for ≤ 8 KiB decoded) before decoding. The recovery sealed key in a
  publish gets the same pre-decode length check.
- **Test:** `an_approval_with_too_many_wraps_is_refused` (`tests/store.rs:475`)
  sends `MAX_WRAPS + 1` wraps and asserts `InvalidWraps`. Before the fix the
  wraps were walked first (and refused only later, on the canonical-epoch
  comparison — for the wrong reason and after the decode work).

### F5 — Medium — small JSON endpoints relied on Axum's implicit 2 MiB default

- **Where:** `crates/pkm-sync-server/src/api.rs:248` (`router`): the `push`,
  `missing_blobs`, `collect_blobs`, and `put_blob` routes named explicit
  `DefaultBodyLimit`s, but `POST /v1/setup`, `POST /v1/pairing/{slot}/messages`,
  `POST /v1/pairing/{slot}/approve`, and `POST /epochs` (raw `Bytes`) did not.
- **Bad input:** a >64 KiB (up to Axum's 2 MiB default) body to `/v1/setup` or
  a pairing message — e.g. a setup attempt with a 2 MiB `device_name` or a
  pairing frame inflated far past the 8 KiB `max_body` the store enforces
  *after* the whole body is read and base64-decoded.
- **Scenario:** no panic — the allocation was bounded by framework default —
  but the bound was invisible in this crate, differed per route (1 MiB vs
  2 MiB vs 4 MiB), and the pairing path decoded the full base64 string into a
  `Vec` before the store's `max_body` check ever ran. A framework upgrade
  changing the default would silently widen every unnamed route.
- **Fix:** `SMALL_JSON_LIMIT` (64 KiB) now layers `/v1/setup`, the pairing
  message POST, and the approve POST (`api.rs:45`, applied at
  `api.rs:296/303/307`); `/epochs` gets the same explicit `JSON_LIMIT`
  (1 MiB) as the other vault JSON routes (`api.rs:253` router). The pairing
  handler still enforces the tighter decoded `max_body` in the store.
- **Test:** `oversized_bodies_are_refused_by_the_limit`
  (`crates/pkm-sync-server/tests/panics_http.rs`) sends a 128 KiB setup body,
  a >1 MiB epochs body, and a 128 KiB pairing message over real HTTP and
  asserts 413 for each, then asserts `/v1/about` still answers 200. Before
  the fix all three were accepted by the extractor (400/404/409 on the
  merits), never 413.

### F6 — Low — vault sequence `+= 1` can overflow in release

- **Where:** `crates/pkm-sync-server/src/store.rs:1901` (pre-fix
  `sequence += 1` in `push`), now `store.rs:1971`.
- **Bad input:** none reachable today (the sequence would need ~10^19 pushed
  versions), but in a release build `overflow-checks` is off, so the counter
  would wrap to 0 and corrupt ordering instead of failing loudly.
- **Fix:** `sequence.checked_add(1)` with an `InvalidData` error on overflow.
  (Regression-checked by the existing push tests; no dedicated overflow test
  is feasible without ~10^19 inserts, and the `to_sql` `expect` on the same
  value would panic first in debug — see D3.)

### F7 — Low — pairing message sequence `MAX(seq) + 1` in SQL can overflow

- **Where:** `crates/pkm-sync-server/src/store.rs:790` (pre-fix SQL
  `COALESCE(MAX(seq), 0) + 1`), now `store.rs:812`.
- **Scenario:** same unreachable-today shape as F6: a slot at `i64::MAX`
  messages would overflow the SQL addition.
- **Fix:** `MAX(seq)` is read and `checked_add(1)` in Rust; overflow returns
  `TooMany`. The `seq as u64` cast that follows is then safe (`seq ≥ 1`).

### F8 — Medium (hardening) — MCP single-item batch results indexed with `[0]`

- **Where:** `crates/pkm-mcp/src/main.rs` — 11 sites indexing
  `result.items[0]` / `preview.items[0]` (pre-fix lines 3167, 3259, 3310,
  3341, 3525, 3613, 3618, 3818, 3823, 3920, 3925).
- **Bad input:** none from the client today — every call site builds a
  one-item `BatchRequest`, and `pkm_vault_fs` validates
  `1..=6` items and returns exactly one result per item or an error
  (`crates/pkm-vault-fs/src/batch.rs:638,803`). The index is therefore an
  invariant, not input-controlled.
- **Scenario:** if the core's contract changed (or a journal mismatch ever
  produced zero items), each of these tool calls would panic its
  `spawn_blocking` task. The panic is contained (the `.await` maps
  `JoinError` to an internal error), but it is still a panic on a reachable
  code path, and eleven copies of the assumption is eleven places to be
  wrong.
- **Fix:** all eleven sites go through `only_item` (`main.rs:31`), which
  returns an `InvalidData` vault error on an empty resultvec instead of
  panicking. Behaviour for every non-empty result is unchanged.
- **Test:** `only_item_refuses_an_empty_batch` (`main.rs:4603`) asserts the
  empty case errors and the one-item case returns the item. (A client-level
  failing-first test is impossible without breaking the core contract; this
  pins the helper.)

### F9 — Low (hardening) — three `expect`s in MCP tool handlers

- **Where:** `crates/pkm-mcp/src/main.rs:2814` (covering patch after
  recalculation), `main.rs:2943` (patch after a changed table edit),
  `main.rs:3588` (`as_object_mut` in `create_typed`'s describe closure).
- **Bad input:** none reachable today. `covering_patch` returns `None` only
  for an empty patch list, and the call site is behind `!patches.is_empty()`
  (`pkm_core::table_recalc::covering_patch`); the table-edit `expect` is
  behind `changed = patch.is_some()`; the object `expect` receives only
  `json!({...})` literals and serialized batch items, which are objects.
- **Scenario:** a core change breaking any of those invariants turns the
  tool call into a `spawn_blocking` panic (contained, surfaced as
  "task failed") instead of a structured error.
- **Fix:** each `expect` is now a checked branch returning
  `VaultError::Io(InvalidData)`. No behaviour change for valid inputs.

---

## Audited, no fix needed (documented-only)

### D1 — Sync-server numeric conversions from stored/query input

- `to_sql`/`from_sql` (`store.rs:2091-2096` pre-fix): `expect`s on
  `u64 → i64` and `i64 → u64` conversions. Reachable values are sequences
  (bounded by F6's checked increment), timestamps (`now() as i64`, always
  ≪ `i64::MAX` for any real clock), and query `after` values. A query
  `after = u64::MAX` reaches `to_sql(query.after)` in `heads_page`
  (`store.rs:1385`): `i64::try_from(u64::MAX)` **panics**. See D2 — this one
  *is* reachable, see below.
- `expires_at as u64` (`store.rs:636,675,705`): values come from
  `at.saturating_add(ttl)` over `now() as i64` (non-negative, far from
  overflow) or from the database (`expires_at` written only by this code).
  A negative stored value would wrap to a huge timestamp, not panic.
  Documented-only: no writer path accepts a negative or attacker-chosen
  value.
- `count as usize >= max_messages` (`store.rs:786`): `COUNT(*)` is
  non-negative; safe.
- `limit as i64` (`store.rs:1441`): `limit` is clamped to `1..=MAX_PAGE` in
  `changes` before the cast; safe.
- `cutoff as i64` (`store.rs:1573`): `now().saturating_sub(grace)` is a
  small non-negative; safe.
- `bytes.len() as i64` (`store.rs:1684`): guarded by `bytes.len() <= MAX_BLOB`
  three lines earlier; safe.
- `created_at as u64` (`store.rs:1157`): `created_at` is written by
  `to_sql(self.now())`; a negative database value would become a huge
  `elapsed` via the saturating subtraction, which only *skips* a rate limit,
  never panics. Documented-only.
- `seq as u64` (`store.rs:832`), `seq as u64` return (`store.rs:807`):
  sequences are ≥ 1 by construction (see F7 for the increment).

### D2 — `to_sql(u64::MAX)` panic via `?after=` — **reachable, see note**

`GET /v1/vaults/{vault}/heads?after=18446744073709551615` (and the same for
`/changes?after=…`) calls `to_sql(after)` with the raw query value:
`i64::try_from(u64::MAX).expect(..)` panics inside `spawn_blocking`. The
blocking task's panic is caught by `blocking()` (`api.rs:985`), which maps
`JoinError` to a 500 `internal` — so the process survives, but every such
request panics a task and logs a panic. Any authenticated device can trigger
it at will, repeatedly.

This was **not** fixed in this pass because the correct fix changes the
`heads_page`/`changes` contracts (reject `after > i64::MAX` as
`rewound`/empty, or clamp) and the client (`pkm_sync::api`) already caps its
own `after` at the server sequence it has seen — auditing that contract
properly is its own change. **Recommended follow-up:** in `heads_page` and
`changes`, treat `after > i64::MAX as u64` as "past the end" (empty page,
`rewound: true` for `changes`) before calling `to_sql`, and add the
`?after=u64::MAX` case to the HTTP tests. Severity in practice: **Low**
(contained panic, 500 instead of a clean empty page; no state corruption —
the transaction is dropped uncommitted).

### D3 — `body_of` serialization `expect`

`serde_json::to_string(version).expect("versions serialize")`
(`store.rs:2101` pre-fix). `Version` is a plain struct of ids, enums, and
strings; serialization cannot fail for any value `push` accepts (already
deserialized from the same JSON). No bad input reaches it. Documented-only.

### D4 — `path.parent().expect(..)` in `put_blob_for`

`store.rs:1637` (pre-fix). `blob_path` always joins
`root/blobs/{vault}/{2-hex}/{blob}`, so a parent always exists by
construction. Input-independent. Documented-only.

### D5 — MCP `items[0]` callers' invariants

Each of the eleven sites in F8 builds its `BatchRequest`/`preview_batch`
request with exactly one item in the same function, and `preview_batch` /
`apply_batch_inner` in `pkm-vault-fs` reject 0 or >6 items and return
exactly one result per item. `journaled_outcomes(...).first()` in
`edit_drawing_value` already uses `.first()`, not indexing. The F8 helper
keeps this safe against core changes; no client input can change the count.

### D6 — MCP mermaid `fence.body_start + patch.start_byte`

`crates/pkm-mcp/src/main.rs:4078-4079` (pre-fix). Both operands come from
`pkm_mermaid`: `body_start` is a line range end inside the note, and
`plan_edits` returns patches *within* the body slice it was given
(`fence.body_start..fence.body_end` at `main.rs:4064`, itself produced by
`find_fences` from line ranges). The sum is therefore ≤ note length in
`usize` (debug-overflow checked in tests; release wrap would need a ~2^64
note). The subsequent `edit_mermaid` call re-plans from the same fence, so
a wrong offset could not persist. Documented-only (core-owned invariant,
same pattern as the vault's other range checks).

### D7 — MCP `mesh.rs` fingerprint slice

`device.key.hex()[..16]` (`crates/pkm-mcp/src/mesh.rs:17`).
`MemberKey::hex()` always emits 64 lowercase hex chars for a `[u8; 32]`
(`crates/pkm-mesh/src/membership.rs:37`), so `[..16]` is always in bounds
and on a char boundary (ASCII). Input-independent. Documented-only.

### D8 — MCP `civil_from_days` arithmetic

`main.rs:3415-3435`. Inputs are `i64` days derived from
`i64::try_from(seconds).unwrap_or(i64::MAX)` via `div_euclid(86_400)`, so
`|days| ≤ ~1.1×10^14`; `era * 400`, `month_part * 153`, etc. stay far inside
`i64`. The `as u64`/`as u32` casts operate on non-negative era-relative
values by construction (Hinnant's algorithm). Not client-reachable: the
only caller is `format_utc(SystemTime::now())` and tests. Documented-only.

### D9 — MCP HTTP transport bounds

`crates/pkm-mcp/src/http.rs:281` sets
`with_max_request_body_bytes(1024 * 1024)` on every per-client
`StreamableHttpService`; rmcp enforces it in `expect_json`. Tool arguments
arrive as JSON values capped by that megabyte. Downstream, `pkm-vault-fs`
already bounds the dangerous shapes this audit would otherwise flag:
`set_cell` rejects `row > 1_000_000 || column > 10_000`
(`crates/pkm-vault-fs/src/sheets.rs:134`), batches are 1–6 items, and patch
ranges are validated against the note source by the transaction layer
(double-checked in debug builds via `read_range`'s clamping,
`crates/pkm-vault-fs/src/note_info.rs:121`). `client_for`'s digest compare
uses `constant_time_eq` over fixed 32-byte digests. No unbounded allocation
found in the MCP crate itself beyond the 1 MiB body cap.
Documented-only.

### D10 — Sync-server request-decode allocations inside the JSON cap

Within the 1 MiB `JSON_LIMIT`, serde_json builds the `Push`/`EpochPublish`
structures; F3/F4 now bound the *derived* allocations (metadata decode,
chunk lists, wrap decodes) that a 1 MiB body could otherwise amplify into
repeated storage/serving. Base64 decoding of `sealed` wraps is now
length-checked first (F4). `missing_blobs` already caps its list at 1024
(`api.rs:1356`). Query params `limit` are clamped to `MAX_PAGE` (500) on
both paged endpoints (`api.rs:1089`, `store.rs:1410`); `wait` is clamped to
`MAX_WAIT_SECONDS` (25). The `RateLimits` map keys are device ids and IPs,
bounded by the limiter windows. No length-prefixed `Vec::with_capacity`,
`repeat`, or decompression path exists in either crate — there is no
compression anywhere in the request path.

### D11 — `heads()` (store-level, unbounded) and `file_versions` history size

`Store::heads` calls `heads_page(vault, 0, usize::MAX)`; the HTTP handler
never uses it (it clamps to `MAX_PAGE`), and the only other callers are
tests and the in-process `Transport` test double. `file_versions` returns a
file's whole retained history unboundedly over HTTP — an authenticated
device can ask for a huge history, but the response is bounded by what the
vault actually stores (the attacker would first have to *store* it through
the capped push path), and the client refuses responses over
`MAX_RESPONSE_BYTES` (8 MiB, `crates/pkm-sync/src/api.rs:13`). The server
side allocation mirrors stored data 1:1. Documented-only; if retained
history ever grows without bound per file, page this endpoint like `heads`.

---

## Verification

All heavy jobs ran through `scripts/run_heavy.sh --wait` on this desktop
(no direct cargo):

- `cargo test -p pkm-sync-server -p pkm-mcp` — **all green**: pkm-mcp 68 +
  2 (bin) tests; pkm-sync-server unit 1, about_http 1, engine 27, epochs 8,
  epochs_http 4, pairing 20, panics_http 1 (new), store 9 (5 pre-existing +
  4 new), web_session 8.
- New tests: `an_inherit_cycle_does_not_hang_heads`,
  `oversized_metadata_and_chunk_lists_are_refused`, `a_grown_blob_file_is_refused`,
  `an_approval_with_too_many_wraps_is_refused` (store level, crafted inputs
  through the real `Store`); `oversized_bodies_are_refused_by_the_limit`
  (real HTTP server, real socket); `only_item_refuses_an_empty_batch` (MCP
  unit).
- `cargo clippy -p pkm-sync-server -p pkm-mcp --all-targets -- -D warnings`
  — clean. `cargo fmt` applied.

No existing test was deleted, skipped, or weakened. Dev-dependencies added:
`rusqlite` and `base64` for `pkm-sync-server` tests (both already normal
dependencies of the crate, so no new transitive code).
