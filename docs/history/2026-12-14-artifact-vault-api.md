# Artifact vault API — slice 1 implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship manifest-declared, permissioned capabilities for two storage targets — daily-note properties (`vault:query:daily-properties`, `vault:action:set-daily-property`) and a declared CSV attachment (`vault:query:csv-rows`, `vault:action:upsert-csv-row`) — and rebuild the Habit tracker starter with a setup choice between them.

**Architecture:** A lazy `artifact-vault-api.ts` module parses an HTML manifest with `type="application/frostflake-manifest+json"`, enforces declared keys/columns/fixed paths/date bounds, and uses existing `NoteHost` primitives (`listDailyNotes`, `readNote`, `properties`, `dailyNote`, `planPropertyEdit`, `sheet`, `planCellEdit`, `editNote`, `objectTypes`) so both hosts use the shared core. CSV reads use the core `sheet` parser, cell writes use core `planCellEdit`, and new keyed rows use the core CSV `insert_row` planner from `iris/csv-tables` (merge `2e530af0`) through a temporary in-memory fence; the lazy module only maps offsets and enforces scopes. Grants are stored with a scope digest and always hash-bound for these capabilities; one grouped prompt covers the manifest.

**Tech Stack:** TypeScript UI, Node test runner, Playwright (web), tauri-driver/WebDriver (desktop).

**Spec:** `docs/design/artifact-vault-api.md`.

## Global Constraints

- No change to `WEB_BROTLI_CAP`, no new WASM in `pkm_web`; vault code loaded through dynamic import.
- English i18n defaults (`t(key, "English …")`) for all new strings; both themes, desktop and phone.
- Changes only through pushed Git commits; RED tests committed and pushed before the fix.
- Never delete user data; writes only via revision-checked core planners; no arbitrary paths.
- Done = `check.yml` 6/6 (check, web, desktop, docker, windows, supply-chain) on one SHA containing `origin/main`.

## Review Focus

- Undeclared key/column: query/action refuses before any host read or write → `artifact-vault-api.test.ts`.
- CSV target: foreign path, undeclared column, stale revision, comma quoting and unchanged header/other rows → same test file.
- Outside daily folder or hidden path: refuses even if a host page returns it → same test.
- Stale revision: `editNote` is called with the read revision; a changed note must fail with no write → same test.
- Byte preservation: inverse patch restores exact original bytes; unrelated frontmatter and body untouched → same test and browser journey.
- Code change: grant with a different content hash or scope digest is refused → `artifact-permissions.test.ts`.

## Tasks

### Task 1: RED contract tests

- [ ] Create `packages/ui/tests/artifact-vault-api.test.ts` with fake `NoteHost` covering the five Review Focus inputs, CSV target cases, 400-day bound and typed values.
- [ ] Extend `packages/ui/tests/artifact-permissions.test.ts` with hash+digest-bound scoped grants and malformed manifest assertions.
- [ ] Run the exact UI unit-test command from the repo, watch the tests fail for missing exports/behavior, commit and push the RED commit.

### Task 2: Shared lazy module and permission storage

- [ ] Create `packages/ui/src/artifact-vault-api.ts` with `parseVaultManifest`, `isVaultCapability`, `scopeDigest`, `queryDailyProperties`, `setDailyProperty`, `queryCsvRows`, `upsertCsvRow`, `permissionPromptText`.
- [ ] Add scoped capability names and optional `scopeDigest` to `artifact-permissions.ts`; add `hasVaultArtifactPermission`.
- [ ] Wire the bridge with an optional `vaultApi` option and strict argument allowlists.
- [ ] Wire `ArtifactView`: dynamic import, grouped prompt, grant/revoke, Undo, i18n strings.
- [ ] Run unit tests GREEN, typecheck, commit and push.

### Task 3: Habit tracker starter

- [ ] Replace in-card state with setup choice (daily notes or .csv), manifest + week strip + streak in `hearth-templates.ts`, description updated.
- [ ] Unit-test the starter source (manifest keys, absence of `frostflake.state`, presence of bridge calls).
- [ ] Commit and push.

### Task 4: Host journeys and docs

- [ ] Add OPFS/IndexedDB journeys for both targets to `scripts/web_hearth.mjs` and desktop steps to `scripts/desktop_window.mjs`.
- [ ] Update `docs/design/hearth.md`, the README Hearth row and `docs/design/PARITY.md`.
- [ ] Run targeted tests and the repository gates under `scripts/run_heavy.sh`; commit and push.

### Task 5: Final gate

- [ ] Fetch `origin/main`; if it advanced, merge/rebase and re-run gates on the resulting SHA.
- [ ] Dispatch `check.yml`, capture run id and all six job results for the final SHA, report them.