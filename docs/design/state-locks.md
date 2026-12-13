# Shared-state lock audit (iris/state-locks-audit)

Scope: every persistent store read or written by more than one component of
the web app (worker, panel or another tab) and by more than one desktop/native
component (Tauri app, MCP server, CLI). The bug class audited is the one fixed
for the OPFS sync state: an unlocked read-modify-write, or a read of a file
snapshot while another writer swaps it, where the two components hold separate
handles on the same store. "Serialized" below means a Web Lock, an IndexedDB
transaction, or an OS file lock held across the whole critical section; an
atomic whole-file rename alone only prevents torn files, not lost updates.

## Web stores

| Store | Code | Readers / writers | Serialization | If two writers interleave | Verdict |
|---|---|---|---|---|---|
| Notes, OPFS | `apps/web/src/storage.ts:71-73`, `:94-107`, `:159-207` | Panel, search batch, sync worker, other tabs | Per-path Web Lock `rust-pkm-note:<path>` around read, conditional write, remove, rename and patch-edit | Without the lock both revision checks pass and one edit is lost; with it the second writer sees the new revision and refuses | Safe (already locked) |
| Notes, IndexedDB | `apps/web/src/storage.ts:226-242`, `:299-348` | Same as above on browsers without OPFS | Each operation is one IDB transaction; conditional writes, removes and renames also take the same per-path Web Lock | Transaction serializes the store access; the path lock keeps check-then-write atomic across connections | Safe |
| Sync state (`state.json`, `bases/`, `outgoing/`) | `apps/web/src/sync-state.ts:30-37`, `:124-158`; wired from `apps/web/src/sync.ts:102-105`, `apps/web/src/sync-worker.ts:208-217` | Sync worker's rounds and the panel's pending/version queries, each with its own state handle; another tab on the same vault | Web Lock `rust-pkm-sync-state:<vault>` around every read/write/clear/reset; IDB variant uses the same lock where Web Locks exist and its own transactions otherwise | Before: a `File` snapshot taken by the panel was invalidated by the worker's `createWritable` swap (`InvalidStateError`), losing pending edits. After: operations queue on the lock name, so no snapshot is held across a swap | **Bug SL-01, fixed** |
| Drafts (per-note editor drafts) | `apps/web/src/drafts.ts:34-42`, `:61-87` | One editor per tab; reload/crash restore reads the same DB | One IDB transaction per operation; `clear` writes the tombstone and deletes the draft in a single readwrite transaction; timestamps come from the queue's logical clock | A newer tab's draft can overwrite an older one, but a draft older than its tombstone is never restored; no check-then-write spans transactions | Safe (tombstone guard) |
| Mesh state | No browser-side mesh store; worker messages only (`apps/web/src/server-worker.ts`), native state in `crates/pkm-mesh-native/src/state.rs` | Native app and MCP/CLI only | See native table | A second process fails with `Busy` instead of appending to the log | Safe (native lock) |
| History / versions | `apps/web/src/sync.ts:282-296`, `:482-497`; no separate local version files | Worker calls the WASM engine; panel asks the worker | Same sync-state lock when the engine writes merge bases; versions themselves are retained by the server | No two local writers on a version store; the panel never writes it | Safe (not a separate shared store) |
| Batch journal (tag-rename preview) | `apps/web/src/browser-host.ts:717-730` | Panel writes the journal on preview and reads it on apply; other tabs can apply it | One `localStorage.setItem` per plan-hash key; apply re-reads the same immutable JSON and note writes use revision-checked `edit` | Same plan bytes in both tabs; note-level revisions stop a second apply from overwriting unrelated edits | Safe |
| Config: server settings and secrets | `apps/web/src/server-config.ts:31-52`, `:55-70`; `apps/web/src/server-keys.ts:32-90` | Panel saves/loads, worker consumes passed-in settings | Public part is one JSON value per key in `localStorage`; each secret is one IDB `readwrite` transaction | Two writers of one key: last writer wins, no partial JSON; no cross-key read-modify-write | Safe |
| Config: browser vault list | `apps/web/src/vaults.ts:34-125` | Welcome/setup UI in each tab (`apps/web/src/main.tsx:318-335`, `apps/web/src/vault-host.ts:44-68`) | Before: synchronous `getItem` → `setItem` of the whole list, with no cross-tab lock. After: every save merges into the list as it exists at write time, with forgotten ids kept as tombstones | Before: tab A's newly created vault vanished when tab B saved a stale list; a stale list could also revive a forgotten vault. After: both creates survive and deletions stay deleted | **Bug SL-02, fixed** |
| Recovery state (web server session) | `apps/web/src/server-session.ts:291-300`, `:493-533` | One tab's session state in memory; secrets in the IDB store above | No shared file; per-tab memory plus the single-transaction secret store | Two tabs hold independent sessions; no shared bytes to tear | Safe |
| "Open a folder" directory handles | `apps/web/src/directory-fs.ts:43-49`, `:53-106` | Panel on pick/restore/forget; other tabs have their own connection | One IDB `readwrite`/`readonly` transaction per handle; key is the directory id | Two tabs remember different ids: both records survive; the same id is last-writer-wins, and no note bytes are copied | Safe |

## Desktop / native stores

| Store | Code | Readers / writers | Serialization | If two writers interleave | Verdict |
|---|---|---|---|---|---|
| Sync state (`state.json`, `bases/`, `outgoing/`, `trust.json`, `wrapping.key`) | `crates/pkm-sync-native/src/lib.rs:219-253`, `:275-313`, `:437-480`; CLI `crates/pkm-sync-native/src/bin/pkm-sync-client.rs:266`, `:435`, `:706` | Tauri service, `pkm-sync-client`, setup/kit flows | `FileStateStore::open_owned` holds an exclusive `owner.lock` for the process lifetime; each write is temp + `sync_all` + rename + directory sync. `clone_for_service` is gated by the single service thread | A second owner fails with `WouldBlock` before reading or writing state; no two processes reach the rename | Safe |
| Batch journal | `crates/pkm-vault-fs/src/batch.rs:478-548`, `:1100-1103`, `:1302-1465` | App, MCP server and CLI against the same vault | In-process `SAVE_LOCK` plus a per-vault file lock (`<namespace>.lock`) held across load → modify → save; save stages to a unique temp and renames | Writers queue on the file lock; the second loads the first's journal before deciding whether the batch id is a resend or a reuse | Safe |
| Recovery state (records, proposals, applied) | `crates/pkm-vault-fs/src/recovery.rs:59`, `:551-576`, `:675`, `:1054`, `:1248-1270` | App/MCP recovery flows, called with the batch-store write locks held | Records and proposals are exclusive `create_new`; renames use `RENAME_NOREPLACE` (or `MoveFileExW` without replace on Windows); callers hold the journal lock | A second writer cannot replace or reuse a record; it fails rather than producing a torn or silently overwritten recovery intent | Safe |
| Drafts / staging files | `crates/pkm-vault-fs/src/staging.rs:25`, `:129`, `:158` | Any host writing a batch | Unique `.pkm-staging-*` names per staged file; no shared index is read-modify-written | Distinct temp names, so two writers cannot clobber each other's staging file; leftovers are pruned by name | Safe |
| Profile | `crates/pkm-vault-fs/src/typed.rs:483-583`, `crates/pkm-vault-fs/src/lib.rs:607` | App, MCP and CLI read the profile file; `set_profile` only replaces an in-memory `Arc` | No local file writer — profile files are managed outside these processes | No two in-process file writers interleave; the in-memory swap is atomic | Safe (no shared file writes) |
| Mesh state (`device.key`, `mesh.log`, `applied`) | `crates/pkm-mesh-native/src/state.rs:1-12`, `:63-75`, `:83-100` | `pkm-mesh run`, `pkm-mcp --mesh`, CLI | `owner.lock` held for the lifetime of `MeshState`; `applied` is temp + rename; a torn log tail is cut off on open | A second process gets `StateError::Busy` and never appends to the same log | Safe |
| Search / vector index | `crates/pkm-vault-fs/src/vector_store.rs:30-31`, `:146-169`, `:206-242` | App and MCP search/index paths | File lock with bounded retries around load-modify-save; temp + rename for the index | The second writer waits or fails busy; it never writes over a held index | Safe |

## Fixes and failing-first evidence

- SL-01 (`apps/web/src/sync-state.ts`): the OPFS and IndexedDB state classes
  moved out of `sync.ts` and every operation now takes a Web Lock named by the
  vault. `apps/web/tests/sync-state.test.ts` opens two independent handles on
  one state folder, races a read against a write and asserts no
  `InvalidStateError`. RED: with `locked()` temporarily changed to `return
  run()`, both tests fail (the read is rejected and the second operation loses
  the race). GREEN: 2/2 pass with the lock; the whole `node --test` suite is
  324/324.
- SL-02 (`apps/web/src/vaults.ts`): `save()` now merges into the current list
  and records forgotten ids, so a stale view cannot erase or resurrect an
  entry. `apps/web/tests/vaults.test.ts` interleaves two lists creating a vault
  over one storage. RED: before the fix only "From B" survived. GREEN: both
  vaults survive; 324/324 tests pass. Existing ordering, duplicate-name and
  forget tests still pass.

No other audited store had an unlocked shared critical section. The IDB sync
state received the same Web Lock for symmetry across hosts; IDB transactions
alone already serialize each single operation, so that part is defense in
depth, not a separately proved data loss.
