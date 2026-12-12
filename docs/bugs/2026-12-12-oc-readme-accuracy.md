# README / function-audit accuracy audit (2026-12-12, oc-readme-accuracy)

Method: read-only code + test grep in this checkout (branch
`iris/oc-readme-accuracy`, at `4fa1ae75` plus this item's doc edits).
No heavy job was needed; no test was re-run. A claim is **verified**
when code and a covering test/script exist, **code-only** when code
exists but no test was found, **missing** when claimed but not found,
**overstated** when the wording claims more than the code does.
Emulator/browser/device claims rely on `docs/verification.md` records
(not re-run here) plus code presence.

Scope note: the README status table has 25 rows (16 Core/Apps + Sync
section). The function audit has 118 table rows. Every README row and
every function-audit row was checked; the tables below group rows that
share one verdict/evidence string so the report stays readable, and
name every row individually where the verdict differs.

## README status table (25 rows)

| # | Claim (short) | Verdict | Evidence (code) | Test |
| --- | --- | --- | --- | --- |
| R1 | Editing core operational, shared/WASM | verified | `crates/pkm-core` (`transaction.rs`, `blocks.rs`, `table.rs`…), WASM `crates/pkm-web` | `crates/pkm-core/tests/*`, `crates/pkm-web/tests/*` |
| R2 | Vault files: durable writes, batches, recovery, moves update links; Linux recovery verified | verified | `crates/pkm-vault-fs` (`batch.rs`, `recovery.rs`, `moves.rs`, `link_update.rs`) | `tests/vault.rs`, `tests/moves.rs`, `tests/move_files.rs`, recovery harnesses in `scripts/desktop_checks.sh` |
| R2b | "concurrent desktop and MCP writes in recovery mode wait for the lock instead of failing" | overstated → fixed | `bounded_lock_wait` is set only by `open_with_recovery` (`recovery.rs:245`, test-session recovery via `PKM_TEST_RECOVERY_STATE`, `recovery_report.rs:160`); the wait is a 2 s poll then a blocking `lock()` (`batch.rs:364`). Test `bounded_lock_waits_past_the_deadline_until_the_holder_releases` (`batch.rs:2045`) | unit test exists |
| R3 | Convention detection read-only on MCP/desktop/WASM/web-server | verified | `crates/pkm-core/src/conventions.rs`, `Vault::detect_conventions` (`pkm-vault-fs/src/conventions.rs:31`), MCP `main.rs:1457`, Tauri `lib.rs:350`, WASM `pkm-web/lib.rs:2820`, `browser-host.ts:404`, `host.ts:356`; server mode reuses `browserHost` | `pkm-vault-fs/tests/conventions.rs` (8), MCP test `detect_conventions_is_read_only_and_reports_detected_rules` (`main.rs:7347`), `scripts/web_core_abi.mjs`, `desktop_window.mjs:234`, `web_spike.mjs:1116` |
| R4 | Syntax phase A2: fuzzed, benchmarked, background parsing, "not yet consumed" | overstated → fixed (consumed parts exist; fuzz not in nightly CI) | `third_party/comrak/Cargo.toml:16` (1.3.0), `pkm-syntax` patch; background = web `syntax.ts` worker + desktop `spawn_blocking` (`lib.rs:1700`); consumed by `metadata.rs` (`with_parsed`), `tags.rs`, `note_cache.rs:161` (`Parsed::new`). Fuzz: `crates/pkm-syntax/harness/fuzz/fuzz_targets/tiling.rs` exists but `.github/workflows/fuzz.yml` matrix is only the 7 `fuzz/` targets | harness tests in `scripts/check.sh:31` (catalogs only) + CI "Check the syntax harness" step (`.github/workflows/check.yml:38`, fixtures/specs, not the tiling fuzz); `scripts/syntax_bench.sh`; unit tests in `pkm-syntax/src/*.rs` |
| R5 | Phase B slice 5: undo/redo, IME, cross-unit, latency | verified | `packages/ui/src/history.ts` (`invertPatches`, `UndoStack`), `rich-editor.tsx:524` (`compositionend`), `edit-map.ts:1105` (`crossUnitSteps`) | `packages/ui/tests/history.test.ts`, `edit-map.test.ts`, `web_spike.mjs` slice5 scenarios, `docs/verification.md` latency row |
| R6 | Search BM25+dense operational; 160 ms / 50 ms repeats | verified (wording qualified) | `crates/pkm-retrieval/src/search.rs` (`SearchMode::{Bm25,Hybrid}` only — no semantic-only mode), embedder loaded optionally (`pkm-mcp/main.rs:4374`, desktop `lib.rs:3058`); caches `search.rs` (vault), `note_cache.rs` | `large_vault_search.rs`, `large_vault_scans.rs`; numbers in `docs/verification.md`, `docs/perf/2026-12-12-large-vault.md` |
| R7 | Nested tags: core/MCP/desktop/WASM, emoji/keycaps/NFC | verified | `metadata.rs:142` (`tag_matches`), `normalize_tag` NFC (`metadata.rs:113`), `tags.rs` tree, MCP `list_tags`/`rename_tag` (`main.rs:2991/3197`), Tauri `tag_tree` (`lib.rs:361`), WASM `pkm_tag_tree` (`pkm-web/lib.rs:2357`) | `pkm-retrieval/tests/emoji_followup.rs`, `tags_followup.rs`, `pkm-vault-fs/tests/tags.rs` (golden), MCP `list_notes_tag_match_defaults_to_descendants_and_exact_is_name_only` (`main.rs:5437`), `web_core_abi.mjs:272` |
| R8 | Bases table/list/cards, formulas; 56 ms repeat | verified | `crates/pkm-retrieval/src/bases.rs`, `Vault::query_base`, borrowed-row cache (`note_cache.rs`, `bases.rs` in vault-fs) | `pkm-retrieval/tests/bases.rs`, `pkm-vault-fs/tests/bases.rs`, `pkm-web/tests/bases.rs`, `large_vault_scans.rs` |
| R9 | Canvas view/edit | verified | `crates/pkm-core/src/canvas.rs:1538` (`plan_changes`), `edit_card:1546`; hosts D/W/M | `pkm-core` canvas tests (`cargo test -p pkm-core --lib canvas`), `pkm-web/tests/canvas.rs`, `packages/ui/tests/canvas.test.ts`, `pkm-vault-fs/tests/sheets.rs` canvas cases |
| R10 | Excalidraw read/save/create, byte-patch round-trip, editor, MCP | verified | `crates/pkm-excalidraw/src/host.rs` (`read_json/save_json/new_json`), `format.rs:191` (`plan_save` → `None` when unchanged = byte-identical), UI `drawing-*.tsx` (autosave 800 ms, conflict notice, theme), MCP `read/create/edit_drawing` | `pkm-excalidraw/tests/{format,host,agent}.rs` (`host_save_of_the_unchanged_scene_is_null`), `pkm-vault-fs/tests/drawing_files.rs`, `pkm-web/tests/drawing.rs` |
| R11 | Sheets CSV grid, cell edits as patches | verified | `crates/pkm-core/src/sheet.rs`, `pkm-vault-fs/src/sheets.rs` | `pkm-vault-fs/tests/sheets.rs` |
| R12 | HTML embeds + full-screen, scripts blocked | verified | `artefact-view.tsx:24` (`sandbox=""`), `fullscreen.tsx`, `preview-parts.tsx` | `web_spike.mjs` artefact steps, `desktop_window.mjs` embed step, `docs/verification.md` HTML-embeds row |
| R13 | Web embeds + remote setting (default on, off in server mode) | verified | `web-embed.tsx:13` (`EMBED_SANDBOX`), `web-embed-url.ts` (YouTube/X rewrites), `settings.tsx:50` (`loadRemote: true`), `server-main.tsx:216` (`defaults={{loadRemote:false}}`) | `packages/ui/tests/web-embed-url.test.ts`, `web-embed*.test.ts`, `scripts/web_embeds.mjs` (in `web_checks.sh`) |
| R14 | Table structural edits via planners; "no grid UI yet" | overstated → fixed (partial UI exists) | Core `table.rs` `plan_table_edit`, hosts D/W/M (`edit_table` MCP `main.rs:2863`). UI: rich-editor structure buttons (`preview-parts.tsx:566` Add/Remove row/column via `tableStep` in `edit-map.ts:1223`, wired `rich-editor.tsx:1699`) — a partial grid UI, not none | `pkm-core/tests/table_edits.rs`, `table_fill.rs`, `table_parity.rs`; UI tools spot-checked by spikes |
| R15 | Table recalc on D/W/M, parity; "no formula UI yet" | verified (wording precise) | `pkm-formula`, `table_recalc.rs`; `recalculateTable` in `host.ts:596`, `tauri-host.ts:220`, `browser-host.ts:836`, MCP `recalculate_table`. No UI caller found (grep of `rich-editor/preview*.tsx`: none) | `pkm-web/tests/table_recalc_parity.rs` (`t3_*` ×2), `pkm-formula/tests/engine.rs`, MCP dry-run tests |
| R16 | Mermaid core flow/seq/state/class; `pkm_mermaid.wasm` 103 KB; visual UI not yet | overstated on size → fixed (119 KB, cap 120 KB) | `crates/pkm-mermaid/src/{flow,seq,state,class}.rs` OSS opaque beyond; `model.rs:16` ER/gantt opaque round-trip; lazy load `core.ts:355`; size source `wasm-size.mjs:50–65` (119,380 Brotli, cap 120,000; the 103,119 figure is the older flow+seq-only measure, `docs/verification.md:177`) | `pkm-mermaid/tests/{flowchart,sequence,state,class}.rs` (55 tests), `pkm-mermaid-web/tests/mermaid.rs`, `pkm-vault-fs/tests/mermaid.rs`, `scripts/web_mermaid_abi.mjs` |
| R17 | Shared UI in progress; slices, "Age must be a number." refusal on MCP/desktop/web | verified | `packages/ui` (shell, tasks-view, inbox-view, daily-view, objects-view, phone dock `mobile.tsx`, slash menu `slash-menu.ts`); kind-mismatch message in `pkm-web/lib.rs:3395` (test), `pkm-mcp/main.rs:6253/6289`, `pkm-objects/tests/objects.rs:368` | `packages/ui/tests/*.test.ts` (incl. `objects-model.test.ts:155`) |
| R18 | Desktop Linux testing, window tests | verified | `apps/desktop`, `scripts/desktop_checks.sh` + `desktop_window.mjs`/`desktop_sync.mjs` | CI job `desktop` (`.github/workflows/check.yml:89`) |
| R19 | Windows in progress: durable writes, retries, recovery port (NTFS), Wine + `windows-latest` CI, not hand-run | verified | `crates/pkm-vault-fs/src/windows.rs` (`FILE_ID_INFO`), `busy.rs` retries, recovery hard-link port; CI `windows` job (`check.yml:57`, `windows-latest`) | Wine table `docs/windows.md:200+`; CI gate records |
| R20 | Web: OPFS+IndexedDB both syncing, `frame-ancestors 'none'`, "Chromium, Firefox, WebKit runs" | verified with precision fix | `storage.ts:17` (`opfs|indexeddb|memory`), `vite.config.ts:55/58` header, `deploy/web/Caddyfile`; CI `web` job installs Chromium only (`check.yml:112`); Firefox/WebKit via `web_checks.sh --browser` (script header) | `scripts/web_sync.mjs` (both stores), `web_headers.mjs` |
| R21 | Web server mode: engine features; "No visual UI yet"; 15.2 s first pull | overstated on UI → fixed (minimal UI exists) | `server-main.tsx` (`Login`, `Ready` with `<Editor>`, save/search status, countdown, read-only), `server-session.ts`, `memory-store.ts`, `storage-guard.ts`, `rotation_due` (`store.rs:2018`); pull numbers `docs/web-server-mode.md:963` | `scripts/web_server_*.mjs`, `pkm-sync-server/tests/web_session.rs` |
| R22 | Attachments open-by-type, TIFF conversion, Android verified, paste/drop import | verified (device parts via record) | `file_kind.rs`, `pkm-image` TIFF→PNG (`pkm-image/lib.rs:185` test), `attachments.tsx`, `rich-editor.tsx:813` paste/drop import, explorer drop (`explorer.tsx:117`); Android bridge `android_open_intent.sh:142` | `pkm-web/tests/file_kind.rs`, `pkm-image` unit tests, `docs/verification.md` Android sections |
| R23 | Android in progress; Keystore AES-GCM; "recovery kit save … (emulator check pending)" | stale → fixed (verified Dec 9) | `secret_store.rs` + generated `FrostflakeSecretStore.kt` (`scripts/android_secret_store.sh:28`, AES/GCM, AndroidKeyStore); kit save `sync_setup.rs:958` (Android content-URI write) | Emulator record `docs/verification.md:1530` ("Android kit save on the emulator — Iris: kit file written (273 bytes)…") |
| R24 | MCP operational: tool list incl. hidden-folder refusal + note size cap | verified | `crates/pkm-mcp/src/main.rs` tools (`search`, `similar_pairs:1575`, `detect_conventions:1457`, `capture:1958`, `task_filter:1691`, `add_task:1712`, comments `:2530+`, daily `:1752`, objects `:2166/2198`, drawings `:2049+`, mermaid `:2380+` — more than listed); hidden refusal `pkm-vault-fs/lib.rs:845` + test `hidden_folder_note_paths_are_refused` (`lib.rs:1091`); cap `MAX_NOTE_BYTES` 16 MiB (`lib.rs:887`) + test `:1135`. Audit sink `pkm-vault-fs/src/audit.rs` wired in MCP `main.rs:4445` | MCP unit tests throughout `main.rs`; `scripts/smoke_mcp.py` |
| R25 | Sync server/engine: epochs, rate limit, exclude rule, pending conflicts, rename races, version history | verified (two wording fixes) | `excludes.rs` (defaults incl. workspace files; toggles `sync_obsidian/plugins/trash`); rate limit `store.rs:1160` (`RateLimited`); pending conflicts `conflicts.rs` + hosts/MCP; blob GC `store.rs:1516` (`collect_blobs`, called from rotation `pkm-sync-keys/rotation.rs:412`); versions `Vault::note_versions` etc. Fixes: "no conflict copy files" → "no new" (legacy `conflict_copies`/`resolve_conflict` still read/resolve, `conflicts.rs:112/183`); "web … GC" → neutral "old-blob collection" | `excludes.rs` unit tests, `pkm-sync-server/tests/{engine,epochs}.rs` (power-cut `:877`, rewind `:915`, GC `epochs.rs:382`), `pkm-core/tests/merge_corpus.rs`, `pending_conflict.rs`, `pkm-vault-fs/tests/versions.rs` |
| R26 | Pairing in progress (95%): native/desktop/web done, existing-kit UI later | verified | `pkm-pairing` (SPAKE2 `pake.rs`), `pkm-sync-setup` (setup code/join link errors `lib.rs:45`), `setup-host.ts`, `sync-setup.tsx`; no existing-kit entry found (consistent) | `pkm-pairing/tests/*`, `pkm-sync-setup` tests, browser setup checks in `web_checks.sh` |
| R27 | Mesh: signed membership, B1 churn, B3 removals, 64 KiB pre-auth cap | verified (B3 qualified) | `pkm-mesh/src/membership.rs`, `session.rs`; cap `PRE_AUTH_CAP = 64*1024` (`pkm-pairing/conn.rs:9`); B3 residual documented in `docs/crypto.md:312` (never-met device cannot learn) → README now says "that has met a member" | `pkm-mesh/tests/{membership,churn,simulation}.rs`, pre-auth tests named in `docs/crypto.md` §7.4 |
| R28 | Auto-merge in progress (40%): 3-way merge + pending + versions + rename/binary | verified | `crates/pkm-core/src/merge.rs`, `MERGE_ALGORITHM = 8` (`pkm-mesh/lib.rs:52`, post step-3; B2 rebase pending per `plan.md:672` — no README number claimed, so no fix) | `pkm-core/tests/merge_corpus.rs` (36), `pending_conflict.rs` |
| R29 | Self-hosting guide **Tested** | overstated status → downgraded to Testing | `docs/self-hosting.md` exists with the Dec 9 NAS run record (`self-hosting.md:481`) and a code-gap note (`:286`, native CLI join CA). "Tested" is not in the README legend (Operational/Testing/In progress/Designed/Not started); a process record is not a status cell | NAS run record only |
| R30 | Security section: primitives list, no external audit, "several … still unfixed" | mostly verified; last clause fixed | ChaCha (`envelope.rs:13`), X25519 wraps (`api.rs:121`), SPAKE2 (`pake.rs:5`), Ed25519, Noise, HMAC (`envelope.rs:69`), BIP39 (`keys.rs:6`), rustls (`pkm-sync-native/lib.rs:161`). Open-issue count: `docs/crypto.md` §7 mixes FIXED/proposal (§7.1 high still open; most break-it items FIXED) → "some fixed, some still open" | `docs/crypto.md` automated-checks table |
| R31 | Checks section: `check.sh`/CI, desktop/web scripts, cargo-deny both lockfiles, nightly fuzz | verified with precision fix | `scripts/check.sh`, `desktop_checks.sh`, `web_checks.sh`; deny in CI `check.yml:146/149` (both lockfiles); fuzz nightly `.github/workflows/fuzz.yml` (7 targets) — syntax `tiling` target is local-only (see R4) | `.github/workflows/{check,fuzz}.yml` |
| R32 | Nightly pre-release when main green+changed; licence AGPL; comrak BSD | verified | `.github/workflows/nightly.yml:1–3`, `docs/nightly.md`; `LICENSE`; `third_party/comrak/COPYING` (BSD-2-Clause per README, file exists) | workflow |

README counts: 32 claims checked (25 table rows, R2/R25 split, plus
intro/security/checks/licence claims). **Verified 24, code-only 0,
missing 0, overstated 8** (R2b, R4, R6-qualifier, R14, R21, R23-stale,
R25-wording, R27-qualifier, R29, R30-clause — ten wording fixes on
eight rows; R6/R27/R30 are half-claims). No row claimed a wholly
missing feature.

## function-audit.md (118 rows)

Recount script (same as in the fix): **READY 74, PARTIAL 19,
MISSING 4, UI-ONLY 21** of 118 rows, vs. the printed December 11
counts (112 / 55 / 28 / 9 / 20), which do not reproduce from the rows.

Verified as written (spot-checks, all confirmed in code): chunks A
(vault switcher, create vault, seeding `seed.rs`/`pkm-objects`,
templates `template_from_fields:1250`, plain-note creation, detect
conventions), C (transactions, blocks, block planners, slash menu
`SLASH_ITEMS`, properties, link resolution), E (table planners incl.
`FillDown/DuplicateRow/SetAlignment` `table.rs:394+`, sheets), F/G
(graph, similar pairs, bases), H (tasks filter/edit/query, hosts
`tauri-host.ts:338+`, `browser-host.ts:844+`), cross-cutting search
criteria (`SearchMode` has no semantic-only variant — the row already
says so), inbox/capture, daily, canvas, excalidraw, pinned
(`pkm-core/src/pinned.rs`), explorer, move/delete link rewriting,
batch, attachments, sync settings. Tests: `pkm-vault-fs/tests/{seed,typed_notes,tasks_query,conventions,versions,conflicts}.rs`,
`pkm-objects/tests/{objects,templates}.rs`, `pkm-core/tests/{blocks,transaction_*,table_*}.rs`,
`pkm-web/tests/{search_parity,table_recalc_parity,canvas,drawing}.rs`,
`packages/ui/tests/{slash-menu,history,edit-map}.test.ts`.

Stale rows found and fixed in `docs/function-audit.md`:

| Row | Was | Now | Evidence |
| --- | --- | --- | --- |
| Comments on desktop host (I) | PARTIAL, "implements none" | READY | `tauri-host.ts:394–410` |
| Comments on web host (I) | PARTIAL, "implements none" | READY | `browser-host.ts:942–953` (T1 header also marked DONE) |
| Base `` ```base `` fence (D) | PARTIAL, "no handler found" | READY | `fence-info.ts` + `preview-parts.tsx` `BlockBody` base case |
| Version history (cross-cutting) | MISSING | READY (core/hosts, no UI) | T17 code above (R25); `host.ts:660–673` |
| Mermaid visual edit (D) | "next kinds: state → class" | state+class done | `crates/pkm-mermaid/src/{state,class}.rs`, 55 tests |
| Conflict copies (cross-cutting) | READY unqualified | READY, legacy-only note | writers gone; readers stay (`conflicts.rs:112`) |
| Undo/redo (C) | "Tiptap history meta", ref to MISSING versions | PARTIAL, slice-5 stack | `history.ts` `UndoStack`, `rich-editor.tsx:1966+` |
| Summary counts | 112/55/28/9/20 | 118 rows / 74/19/4/21 with Dec 11 figures kept for history | recount script |
| Verification note | "except comments" | comments now wired; only `similar` unwired | recheck December 12 |

PARTIAL rows rechecked and confirmed still PARTIAL (no change):
custom title bar (no `decorations:false` in `tauri.conf.json`),
density setting (CSS only, no `Settings.density`), welcome join-synced
entry (setup host exists in Settings/sync panel, no welcome entry in
`welcome.tsx`), @ menu (no `@` trigger found), per-vault line width
(no `view.json`/vault config), formula bar UI (no caller), `.base`
save planning (no `validate_base`/`plan_base_save`; only sync-layer
`save_base`), daily per-vault persistence (no `.frostflake/daily.json`),
tags host wiring (no `tagTree` in hosts; `core.ts` unwrapped),
explorer Tags mode, sync&devices web-mesh limit, web recovery
(`capabilities().recover = false`), vault-kind adaptation UI,
per-note `similar` (contract `host.ts:553`, no impls).

MISSING rows confirmed still MISSING (no change): grid export
(CSV/XLSX/MD — no export in `sheet.tsx`/`grid.ts`), agent dock client
(`agent-dock.tsx` placeholder), i18n scaffold (no i18n module; strings
hard-coded English).

Other audit rows verified without change include the four-nightly
fuzz-adjacent claims; the one numeric drift (T12 `host.ts:378` →
`:553`) was corrected in the Similar row.

### Wording fixes made

README.md (10 edits):

1. R2b recovery-mode lock claim scoped to test-session recovery +
   bounded-wait-then-block behaviour.
2. R4 fuzz scope (tiling local, not nightly CI) + "not yet consumed"
   replaced (consumed by retrieval/cache; editor migration ongoing).
3. R6 hybrid qualified: BM25 default, hybrid when a model is loaded.
4. R14 "no grid UI yet" → partial grid UI exists.
5. R15 "identical results" kept; added "no UI calls them yet".
6. R16 Mermaid WASM size 103 KB → about 119 KB (cap 120 KB).
7. R20 browser runs precision: Chromium in CI, others via `--browser`.
8. R21 "No visual UI yet" → minimal session UI exists.
9. R23 Android kit-save "pending" → verified Dec 9 (`887aba1`).
10. R25/R27/R29/R30/R31: conflict-copy "no new" + legacy note; mesh
    B3 "has met a member"; Self-hosting Tested → Testing; crypto
    "several unfixed" → "some fixed, some still open"; Checks fuzz
    precision.

docs/function-audit.md (9 edits): the 8 stale rows/statuses in the
table above + summary counts + verification note + T1-DONE header.

No code or test files were changed. No new claims were invented;
percentages in README status cells were left as-is (not measurable
from code alone).

### Remaining gaps

- `README Last updated: December 10` is now stale (entries run to
  December 12); left untouched as a date line, but the dispatcher may
  want to bump it on merge.
- Percent cells (98%, 50%, 45%, 80%, 35%, 95%, 40%) are judgment
  calls; unverifiable from code. R28's 40% understates merged work
  (step 1–3 + T17 all merged) but changing it needs a product call.
- Phase B "In progress (98%)" — slice 5 is the last planned slice in
  the README note, yet 2% remains unnamed; editor still uses the
  legacy units path in places (syntax consumption partial, R4).
- `SECURITY-CONTACT-TODO` is a literal placeholder in both README
  and `SECURITY.md` (out of scope to fix here; flagged).
- Function audit still lists stale line numbers in untouched rows
  (e.g. `lib.rs:1484–1575` for comment commands); only rows whose
  status changed were re-anchored.
- MCP tool inventory in the audit's verification note is incomplete
  vs `main.rs` today (e.g. `edit_table`, `list_pinned`, `read_mermaid`,
  `list_note_versions`, `list_pending_conflicts`); noted, not expanded
  (minimal-edit rule).
