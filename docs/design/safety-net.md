# Local safety net

Status: approved by the user on December 14 (Plainva-inspired decision: "every write is
snapshotted locally; browse, diff, restore, recover deleted files, daily ZIP backups").
Priority one is data safety. Slice 1 is in `iris/safety-net`; daily ZIP backup is slice 2
unless time allows.

## Intent and why

A synced vault is not a backup: sync propagates a bad write and an accidental delete to
every device. Version history T17 only exists when a sync source retains versions, so an
unsynced or external vault has no local undo. This design gives every vault a private,
local, content-addressed history of the bytes that a write replaced, plus a vault-level
"Recently deleted" list, independent of sync. Nothing is written into a vault the user
has not approved for editing, and nothing the app holds is ever deleted by the app.

## Goals

- Snapshot the previous bytes before **every** write through the core: desktop, MCP,
  web, Android, sync applying remote changes, and external edits detected on a scan.
- One per-note timeline combining local snapshots and retained sync versions: browse,
  diff, restore as a new revision-checked write.
- Recently deleted: union of snapshot tombstones and `.trash`/`.trash-meta`, including
  files deleted outside the app (detected on scan).
- Daily ZIP backup on desktop/Android to a chosen folder (default off), N=14, atomic,
  verified by reading the ZIP index back; web gets "Download backup ZIP" and a weekly
  reminder.
- Settings → Safety: retention, backup folder, last backup time, storage used.
- MCP `list_versions`/`restore` for agents, inside the caller's read/write scopes.

## Non-goals and anti-goals

- No encryption scheme of our own. Snapshots are as sensitive as the vault and inherit
  its at-rest story (full-disk encryption / OS keychain): a stolen, unlocked device
  already has the vault. The store lives outside the vault so a vault-only sync or
  backup never copies it, and so external vaults are never modified.
- No history is written into an external vault or into a read-only vault.
- Restoring never rewrites history: it is a normal revision-checked write of the old
  bytes, so a concurrent edit produces a conflict, not a silent overwrite.
- The app never deletes the user's data. Pruning applies only to this private cache,
  and never to the only retained copy of a file inside its recovery window.
- `pkm_web.wasm` does not grow (`WEB_BROTLI_CAP = 570_000` unchanged). New web code
  goes into a lazy module or the TypeScript host.

## Constraints

- Core is Rust; desktop and MCP write through the same `Vault`, so one hook covers both.
- Web has no filesystem: the web host implements the same store over OPFS (with a Web
  Lock per note) or IndexedDB fallback, in TypeScript, not in WASM.
- Sync and scan paths already stage durable writes and already capture `before_bytes`
  in the batch journal; the snapshot hook reuses those bytes rather than re-reading.
- All changes go through pushed Git commits; every bug fix gets a failing-first test;
  gates are `scripts/check.sh`, `scripts/web_checks.sh` and `scripts/desktop_checks.sh`
  through `scripts/run_heavy.sh`, plus `check.yml` 6/6 on the final SHA.

## Approaches considered

1. **Append-only log inside the vault** (`.frostflake/history/`): simplest hook, but it
   writes into external vaults, syncs private data, and breaks the "never modify a
   vault we only read" rule. Rejected.
2. **Host-side snapshot store outside the vault** (chosen): one Rust implementation in
   `pkm-vault-fs` for desktop/MCP/Android, one TypeScript implementation in the web
   host. Costs two implementations but keeps vaults clean, works offline and for
   external vaults, and lets each host use its own durable primitives.
3. **Rely on filesystem snapshots only** (Time Machine / btrfs): not available on every
   platform, not per-note browsable, and cannot drive a UI. Rejected as the product
   answer; the ZIP backup is the portable version of this idea.

## Design

### (a) Local snapshots

A `SnapshotStore` is opened on a private directory chosen by the host per vault:
`<app state>/snapshots/<vault-id>/` on desktop/Android, an OPFS or IndexedDB database
per vault on web. It is created 0700 and never placed inside the vault root.

Format: `blobs/<sha256>` holds exact bytes; `index/<encoded-path>.jsonl` is an
append-only record list `{id, path, hash, size, at, kind, deleted}`. The hash is the
content address, so repeated identical writes of a note add no blob. A record is
created only when the previous bytes differ from the newest retained record for that
path (dedupe); a delete appends a tombstone record with `deleted: true` and the exact
last bytes, which is what makes deleted-file recovery possible.

Write order for a note write: read exact old bytes → write blob to `blobs/.tmp-*`,
`fsync`, atomic rename onto `<hash>` → append one index line, `fsync` → allow the core
write. A crash at any point leaves either no record or one complete extra snapshot;
the core write has not happened yet, so no old bytes are lost. A torn final index line
is ignored on load. The store never edits or removes a blob that another record still
references. Path keys are NFC + casefold for lookup safety, while the stored path is
the exact vault-relative string.

Retention: all records from the last 7 days, then the first record of each UTC day for
90 days, then a size cap configured in Settings. Pruning is oldest-first over *cache
bytes* only, and it skips the last retained copy of a path inside the deletion window
(30 days by default) even if the cap is exceeded. The original of a picture or PDF
that was written over with marks is never pruned. Retention never touches `.trash`,
the batch journal, sync versions, or anything in the vault.

Coverage: the hook sits at the durable-write boundary in `Vault` (desktop, MCP,
Android) and at the equivalent host write in web. Sync apply and scan-detected
external edits call the same hook with the bytes they are about to replace. A vault
opened read-only takes no snapshots.

### (b) One timeline

`NoteVersion` from `pkm-core::versions` is the common row: `{revision, time, device,
size}` with `source: local | sync`. The timeline merges local snapshot records with
`HistorySource` versions, newest first, and de-duplicates identical consecutive rows.
Selecting a row shows the existing linear-memory diff (`pkm_core::compare::compare_lines`
on both UTF-8 texts; non-UTF-8 is shown as binary, never decoded). Restore calls the
existing `Vault::restore_note_version` path with a snapshot-backed `HistorySource`, so
the restore is a revision-checked write and creates a new snapshot of what it replaced.

### (c) Recently deleted

Vault-level list = snapshot tombstones (including files deleted outside the app,
captured when a scan notices the path disappeared) ∪ entries read from `.trash` and
`.trash-meta`. Each row carries the exact last bytes, the time and the original path.
Restore writes those bytes back at the original path through the revision-checked
write, refuses if the path is now taken, and never removes the trash entry or the
snapshot (recovery is additive).

### (d) Daily ZIP backup (slice 2)

Desktop/Android write one ZIP per UTC day to a user-chosen folder; default off until
the folder is chosen. N=14, oldest-first. The ZIP is built to a temp file in the target
folder, flushed and `fsync`ed, atomically renamed, then verified by reading its central
directory back and comparing the entry list and sizes. `.trash` is excluded by default
with a Settings toggle. Web offers "Download backup ZIP" and a weekly reminder; it
cannot write to an arbitrary folder. The backup never deletes anything except the
oldest of its own ZIPs beyond N.

### (e) Settings → Safety and MCP

Settings shows retention days and size cap, backup folder, last backup time and store
size, with a "Delete local snapshots" action that is scoped to this private store and
asks for confirmation. MCP exposes `list_versions` (merged timeline), `read_version`,
`restore_version` and `recently_deleted`; read tools obey `--read-scope`, restore obeys
`--write-scope`, and no tool returns bytes for a path outside scope. Restore remains a
deliberate agent action with a reason in the audit log, never part of a batch replay.

## Privacy and crash safety summary

Snapshots are a copy of the user's notes: same sensitivity, same at-rest story, private
0700 store outside the vault, no network path, no keys or tokens in records or errors.
Every durable step is temp + `fsync` + atomic rename or append + `fsync`; a power cut at
any instruction boundary can only lose the newest snapshot for the write that did not
land, never the previous bytes of a write that did.

## Slices and status

- Slice 1 (this branch): core store and hook on desktop/MCP and the web host; per-note
  timeline with diff and restore; Recently deleted with restore; tests in core, web,
  desktop window and MCP; README, PARITY and verification updated.
- Slice 2 (built December 15 on `iris/safety-net-3`): daily ZIP backup, Settings → Safety
  controls and the weekly web reminder. The ZIP is stored-method with a
  manifest of exact paths, sizes and SHA-256 hashes; it is fsynced, atomically
  renamed and read back in full before success is reported. Restore verifies
  every hash and writes only into a new folder. Retention deletes only our own
  date-named ZIPs beyond the chosen count, never the newest and never a user
  file. Web downloads on demand with a weekly reminder; desktop and Android
  share the Tauri host and back up on open plus daily while running.
