# Audit: user-facing error messages (MCP, desktop, web, shared UI)

Date: 2026-12-12. Scope: `crates/pkm-mcp` (incl. the core errors it forwards
via `vault_error_value`), `apps/desktop` (host + Tauri commands),
`apps/web` (host, stores, sync/session), and `packages/ui` (shared error
text). Criteria: plain language a non-engineer understands; no raw
anyhow/debug dumps shown to users; no secrets, tokens, or absolute
filesystem paths outside the vault in messages; typed/stable error codes
preserved (messages may change, codes stay). No error semantics or control
flow changed.

There is no i18n catalogue yet (plan defers it), so the existing pattern of
inline English defaults was kept.

Verification: `cargo test -p pkm-vault-fs -p pkm-mcp -p pkm-core -p
pkm-objects -p pkm-profile` (all green), `cargo clippy -p pkm-vault-fs -p
pkm-mcp --all-targets` (clean) and `cargo fmt --check` (clean), all via
`scripts/run_heavy.sh --wait`. JS unit tests (sync-start, daily-model,
objects-model) pass under `run_heavy.sh --wait`. The desktop crate could not
be built here (no WebKitGTK/glib on this host; the `desktop_checks.sh` rig
is the place for it), so its change is a wording-only substitution over a
mechanical `error.to_string()` removal, verified by reading, not compiling.

## Findings

### Leak: raw OS error with absolute vault path reached users

1. **Location:** `crates/pkm-vault-fs/src/lib.rs:364` (`VaultError::Io`
   Display). **Old:** the raw `std::io::Error` text, e.g. `No such file or
   directory (os error 2)` with the absolute vault path, forwarded verbatim
   into MCP `message` fields (`crates/pkm-mcp/src/main.rs:1115`) and desktop
   `CommandError::Failed.message`. **Problem:** leak (absolute path outside
   the vault) + unclear. **New:** named by kind — "the file was not found in
   the vault", "permission was denied by the file system", "a file with
   this name already exists", "there is no room left on the disk", "the
   vault is busy; try again", "the vault could not be read or written";
   damaged/sync-failed keep their plain sentences. Messages authored in the
   crate (no path) are shown as written. Codes unchanged
   (`note_not_found`, `permission_denied`, …). Tests updated: none asserted
   the OS text.
2. **Location:** `crates/pkm-vault-fs/src/typed.rs:556` (`read_profile`).
   **Old:** `profile /home/user/.config/frostflake/profile.json: …`.
   **Problem:** leak (absolute path). **New:** `the profile file is not
   valid: …`. No test asserted it.

### Leak: worker/runtime dumps shown to desktop users

3. **Location:** `apps/desktop/src-tauri/src/lib.rs` (6 sites) and
   `apps/desktop/src-tauri/src/sync_setup.rs` (9 sites):
   `failed("worker_failed", error.to_string())`. **Old:** the Tauri
   runtime's join-error text. **Problem:** dump + unclear. **New:** one
   `worker_failed()` helper: "The app could not finish that step. Try
   again." Same code.
4. **Location:** `apps/desktop/src-tauri/src/lib.rs:886, 906`
   (dropped-file import), `:1121/:1278` (vault list), `:1137` (vault open,
   twice), `:1230` (profile save); `apps/desktop/src-tauri/src/sync_setup.rs`
   (sync state open/save, server settings save, recovery-kit save, sync
   settings save ×3, device-group create, pairing wait, local-network
   listen, server-settings read/parse). **Old:** `… could not be saved: {error}`
   with the OS text. **Problem:** leak + unclear. **New:** the plain
   sentence plus "Check that the app's storage is writable, then try
   again." (or the folder/connection equivalent). Codes unchanged.
   `autostart` keeps the detail in the desktop log line only; the
   Settings problem text is now "Sync could not start. Check the settings,
   then try again."

### Dump: `[object Object]` and error-name prefixes in the UI

5. **Location:** `packages/ui/src/host.ts:908` (`errorMessage`),
   `packages/ui/src/daily-model.ts:151`, `packages/ui/src/objects-model.ts:280`.
   **Old:** `String(error)` for anything unshaped — objects render as
   `[object Object]`; bare strings were passed through only by accident.
   **Problem:** dump. **New:** typed failures keep their message; a bare
   `Error` keeps its message; a non-empty string is shown; anything else is
   "Something went wrong. Try again." The `damaged_state` sentence no longer
   appends the raw message in parentheses.
6. **Location:** `apps/web/src/browser-host.ts:21` (`describe`). **Old:**
   `` `${error.name}: ${error.message}` `` for every bare error, appended to
   sentences such as "The note could not be read: …". **Problem:** dump
   (error-name prefix; browser storage errors can carry storage paths).
   **New:** a shaped `{code, message}` failure keeps its sentence; a bare
   error is still named by kind (its name is the browser's, e.g.
   `NotFoundError`); anything else falls back to the plain sentence. (The
   prefix for genuinely bare errors is kept: it is the only signal the
   caller has, and the store texts below are now plain sentences.)

### Leak/unclear: web store and session messages shown to users

7. **Location:** `apps/web/src/storage.ts:50, 155, 310, 318, 327, 328`
   (`segments`, `check`, `writeIf`/`removeIf`/`renameIf`, `read`/`edit`
   not-found) and `apps/web/src/memory-store.ts:34, 80`. **Old:**
   `Invalid note path: {path}`, `{path} changed since sync read it
   (expected {hash})`, `{path} changed`, `{to} exists`, `Note not found:
   {path}`. **Problem:** unclear (raw hash dump, "since sync read it"
   jargon) — the rollback messages were the one place a hash reached a
   user. Paths are vault-relative, so no absolute leak, but hashes are.
   **New:** "That path is not a vault-relative note path." / "The note
   changed since it was read; nothing was written." / "A note with that
   name already exists." / "The note was not found in this vault."
8. **Location:** `apps/web/src/sync.ts:208, 265`. **Old:** `invalid
   revision or blob id`, `{path} does not exist`. **New:** "That revision or
   blob name is not valid.", "The note was not found in this vault."
9. **Location:** `apps/web/src/sync-start.ts:61`, `apps/web/src/main.tsx:198`.
   **Old:** `Sync could not start: {raw message}`. **Problem:** dump (a
   secret-store or fetch error verbatim). **New:** "Sync could not start.
   Check the settings, then try again." Test updated:
   `apps/web/tests/sync-start.test.ts:91`.
10. **Location:** `apps/web/src/main.tsx:346`. **Old:**
    `This browser does not allow local note storage here. {String(error)}`.
    **New:** the sentence alone.
11. **Location:** `apps/web/src/storage.ts:374` (`openStore` fallback
    reason, shown in Settings → Vault as `(fallback: …)`). **Old:**
    `OPFS failed to open: {raw}`. **New:** "OPFS could not be opened; using
    browser storage instead".

### Unclear: relation and refusal wording

12. **Location:** `apps/web/src/browser-host.ts:819, 1274, 1347`.
    **Old:** `{path} collides with {clash}.` **Problem:** unclear
    ("collides" does not say why). **New:** `{path} already exists in a
    form that differs only by capitals or accents ({clash}).` Same code
    (`equivalent_exists`).
13. **Location:** `apps/desktop/src/tauri-host.ts:47, 82, 104`
    (move/delete refusals). **Old:** `The note could not be moved:
    links_changed.` — the raw batch code as the reason. **Problem:**
    unclear (snake_case code presented as the explanation). **New:** the
    sentence first, the code in parentheses: `The note could not be
    moved. (links_changed)`. The code field is unchanged.
14. **Location:** `crates/pkm-mcp/src/main.rs:1404`
    (`resolve_pending_conflict`). **Old:** `unknown choice {other}`.
    **Problem:** unclear (no valid values named). **New:** `unknown choice
    "…"; use keep_shown, keep_other, or keep_both`. This flows through
    `VaultError::Io`, which now passes crate-authored messages through
    (`InvalidInput`, no OS path).

## Documented only (no change, with reason)

- **MCP startup/operator stderr** (`crates/pkm-mcp/src/main.rs` main,
  `crates/pkm-mcp/src/http.rs`): spoken to the operator who launched the
  process, not to tool callers; absolute paths there (audit log, clients
  file) are the operator's own configuration. The HTTP transport answers
  stay token-free (`401`/`421` bodies carry no detail). The clients-file
  errors name a client id, never a token or digest.
- **Sync `last_error` strings** (`crates/pkm-sync*`, `apps/web/src/sync.ts`):
  already redacted (native service strips the token; web `redact()` strips
  token/key/wrapping). The texts are transport/state sentences; changing
  them is a sync-protocol decision, not wording.
- **`conventions` skipped reasons** (`crates/pkm-vault-fs/src/conventions.rs`):
  returned as structured `SkippedFile.reason` to the caller that asked for
  detection; `walk_error:`/`unreadable:` prefixes are stable machine
  strings, and the OS detail there is a bare file name inside the vault,
  not an absolute path. Left as is.
- **Desktop `failed(error.code(), error.to_string())` pass-throughs**
  (`create_vault` seed, `forget_vault`, `open_vault` profile, etc.): the
  message now comes from the fixed `VaultError` Display, so no path leaks;
  the codes were already stable.
- **`packages/ui` canvas/drawing parse errors**
  (`packages/ui/src/canvas.ts:53`, `excalidraw.ts:45`, `drawing-model.ts:90`):
  already plain sentences shown with the source text fallback; kept.
- **`invalid_json` parse detail** (`types.json: {serde error}`): the serde
  message names a line/column in a vault file, no path, no secret; left.
- **Object/template/profile messages** (`pkm-objects`, `pkm-template`,
  `pkm-profile`): already plain sentences with stable codes; the
  `{:?}`-quoted names are vault-relative type/property names given by the
  caller. Left.

## Summary

- Leak (absolute path in user/agent text): 2 fixed sites in the core
  (plus every desktop `…: {error}` append, 17 sites, now plain).
- Dump (runtime/browser/object stringification): desktop worker failures
  (15 sites), UI `String(error)` fallbacks (3), web `describe` prefix
  cleanup, sync-start/main/storage-seed appends.
- Unclear wording: web store rollback/not-found texts (8), sync-start and
  storage-fallback sentences (3), `collides with` (3), Tauri move/delete
  refusal codes (3), MCP `unknown choice` (1).
- Documented only: 6 groups above.
- Fixed vs documented: 14 findings fixed (covering ~45 call sites), 6
  groups documented with reasons. No error code was renamed; no test was
  skipped or weakened (one assertion updated to the new sentence).
