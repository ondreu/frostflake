# Security hunt — MCP server and sync server (2026-12-12)

Scope: Frostflake built from `origin/main` at `10ac7b32110f86f73d59fec7fdb8c38699fae75e`.
Method: code audit plus live probes against synthetic vaults and a loopback
sync server on the Bazzite build host; no real vault data was touched.

## Findings

### SECRET-01 — whole-vault MCP clients could read/write hidden folders

Severity: **medium**.
Status: **fixed** (this branch).

A client with the whole vault in scope (`--allow-write`, no `--read-scope` /
`--write-scope`, the stdio default and the usual HTTP client config) could
address notes inside hidden folders — `.obsidian/`, `.frostflake/`, `.git/`,
any dot-folder — through `read_note`, `apply_batch` create/edit/delete/move.
Listing, search, daily notes, and folder scopes already refused hidden
segments; the note path itself did not, because with no scope set
`Access::can_write` is true without ever consulting the hidden-segment rule
in `FolderScope::components`, and `portable::check_relative_path` explicitly
allows dot-segments.

Reproduction (synthetic vault, `pkm-mcp --allow-write`, stdio):

- `read_note` `.obsidian/hidden.md` returned the note source.
- `apply_batch` create `.obsidian/pwned.md` → `applied`, file written.
- `apply_batch` create `.frostflake/pwned.md` and `.git/pwned.md` → `applied`.
- `apply_batch` edit `.obsidian/hidden.md` (correct revision) → `applied`.
- `apply_batch` delete `.frostflake/cfg.md` → `applied`.

Impact: an MCP client (the normal deployment: a local agent with
`--allow-write`) — or anything that can drive it, including prompt injection
through note text — could plant files in `.obsidian/` (e.g. a `.md` is inert,
but the same hole reaches `.frostflake/` app state and, with folder creation,
new dot-folders), overwrite or delete config-adjacent notes, and read
"hidden" notes the UI never shows. Scoped clients were not affected (scope
parsing rejects dot-segments).

Fix: `Vault::location` (the note/movable path resolver in
`crates/pkm-vault-fs/src/lib.rs`) now refuses any path with a hidden segment
before opening folders, and batch create/move preparation refuses hidden
targets before creating folders (`crates/pkm-vault-fs/src/batch.rs`). Sync
replication uses `file_location`, not `location`, so synced `.obsidian`
files are unaffected.

Failing-first tests:

- `hidden_folder_note_paths_are_refused` (`pkm-vault-fs` lib) — failed before
  the fix (hidden read succeeded), passes after.
- `creates_and_moves_into_hidden_folders_are_rejected` (`pkm-vault-fs` batch)
  — passes after the fix; the live probe above is the before-state evidence.

### SECRET-02 — unbounded note reads (memory exhaustion)

Severity: **low**. Status: **fixed** (this branch).

`load_note` read note files with `read_to_string` and no size cap. A
multi-gigabyte file with a note extension (`.md`, `.csv`, `.canvas`,
`.excalidraw`) in the vault would be loaded whole into memory by
`read_note`, and again by listing/search indexing paths that load notes.
Probe: a 64 MiB note took 4.5 s and a 67 MB JSON response via `read_note`;
nothing stopped a much larger file.

Fix: `load_note` refuses files over `MAX_NOTE_BYTES` (16 MiB) with the
existing typed `TooLarge` error — metadata check first, then a bounded read
one byte past the limit, mirroring `read_attachment`.

Failing-first test: `oversized_note_is_refused` (`pkm-vault-fs` lib).

## Checked and found sound

Path handling (MCP write/read tools, batch, moves):

- Traversal (`../`, absolute, `C:\`, UNC `\\server\share`, drive-relative,
  ADS `:stream`, NUL/control chars, reserved names `CON`/`nul.md`, trailing
  dot/space, >255 UTF-16-unit segments) refused by
  `pkm_core::portable::check_relative_path` on creates/moves and by
  `FolderScope::components` under scopes; probed live, all refused.
- Symlinks: a symlinked folder or file inside the vault pointing out is
  refused on read (`not_regular_file` / `vault_io_error`), create, edit,
  and delete — the vault resolves every folder with `open_dir_nofollow`
  and opens files with `FollowSymlinks::No`. Probed live.
- Case tricks: batch rejects `case_collision` / `equivalent_exists` /
  `equivalent_folder_exists`; move keeps kind and refuses onto an existing
  different file.

Read-only mode (no `--allow-write`):

- Route removal plus in-method guards: `capture`, `pin_note`, `unpin_note`,
  `edit_note`, comments, canvas/mermaid/sheet writers, `apply_batch`,
  `create_note`, `add_task`, objects, drawings are absent or refuse
  `read_only`. `delete_note`, `rename_tag`, `recalculate_table`,
  `edit_table`, `daily_note` stay offered for dry runs and refuse writes
  with `read_only`; probed live (`daily_note` create and `delete_note`
  write both refused, nothing written).
- Batch/scope/journal guards are re-checked in the vault layer
  (`check_write`), so a direct call that bypasses the router still cannot
  write out of scope (existing tests cover this shape).

Resource limits:

- Batch: 1–6 items, unique journal ids, typed reasons. Probed shape via
  existing tests.
- List/search/tasks/bases: limits clamped (`MAX_LIST_LIMIT=100`,
  `MAX_TASK_LIMIT=100`, bases 1–500 rows, sheet pages ≤500×200); cursors are
  positional names — forged cursors restart or error `invalid_cursor`,
  never escape the folder (probed). No user-supplied regex reaches a regex
  engine in search/tasks/Bases (literal/BM25 + structured queries).
- Deep nesting (60 levels) reads fine; path length is bounded by segment
  rules and the OS.
- HTTP transport: 1 MiB request-body cap, Host allowlist (421 before auth),
  per-token constant-time digest compare, per-client session managers.

Sync server (loopback probe, two vaults, two device tokens):

- No token, wrong token, revoked token, and a valid token for **another**
  vault all return the same 404 (`not_found`) on heads/devices/revoke —
  no cross-vault or cross-device access, no existence oracle.
- Unknown `Host` → 421 before auth.
- Oversized blob upload (33 MiB) is cut by the `MAX_BLOB` body limit.
- Blob read/write is epoch-gated (`device_has_epoch`) and vault-scoped;
  `put_blob` verifies the blob id is the content hash.
- Push with an empty/invalid version set is rejected whole
  (`invalid` + reason); replaying a known `version_id` is the documented
  idempotent behaviour (docs/sync.md), not a forgery vector — versions are
  content-addressed and epoch-checked.
- Error responses are fixed codes (`not_found`, `bad_blob`,
  `session_expired`, …); no paths, SQL, or token material leak. Axum's
  default 422 for malformed JSON names the missing field only.
- `/v1/about` is unauthenticated by design (AGPL source offer) and discloses
  only name/version/license/source URL.
- Pairing/setup endpoints refuse garbage slots/secrets/codes with 404/422;
  setup and pairing writes are rate-limited in the store
  (`MAX_NEW_FRAMES`, epoch publish interval).

## Not fixed here

- SECRET-02's 16 MiB cap also bounds legitimate huge notes: a note over the
  cap becomes unreadable/uneditable through the vault API (the file is
  untouched). Raising the cap is a product decision; the constant is in one
  place (`MAX_NOTE_BYTES`).
- Axum 422 bodies name missing JSON fields (e.g. `setup_code`). Standard
  framework behaviour, no values echoed; left as is.
