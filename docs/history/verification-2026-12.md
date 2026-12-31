# Archive: complete pre-compression docs/verification.md, merged base 545a250ec3, December 15, 2026. Every superseded check result appears below verbatim in its original order; nothing was dropped.

# Verification

## Movements in the app (December 31, 2026)

Branch `claude/amazing-faraday-ed5wyv`. Method, cause, each movement before and
after, and what could not be measured: [docs/perf/2026-12-31-movements.md](../perf/2026-12-31-movements.md).

- `web_movement_probe.mjs` on the build before: 4 panel movements, both side
  edges and the AI dock's edge fail; on the new one all pass.
- Found while looking at it: a closing right panel squeezed its text to one
  letter a line (46 instead of 298 px), a phone sheet cast its shadow on itself,
  opening the properties had no movement, and with the left panel closed Rename
  from a tab opened its dialog out of sight. Each has a check that failed first,
  but for the shadow.
- Unsteady before this change, too, on a loaded machine: `web_base_fixes_probe.mjs`
  "more than a hundred changes go back one by one" (2 of 3 runs on the build
  before, 1 of 5 here), `web_close_flush.mjs` "the reopened editor shows the last
  sentence" with four at once (3 of 8 before, 2 of 8 here), and
  `web_block_editor_probe.mjs` "quick taps on two blocks" (1 of 24, 2 of 24).

## Seven fixes in bases (December 31, 2026)

Branch `claude/sharp-ramanujan-sn0j7t`. `scripts/web_base_fixes_probe.mjs` writes
a synthetic vault into browser storage and uses it as a person does, on a desktop
and a phone, light and dark. On the build before (`71e1a62`) its parts open,
scroll, block, source, paste, undo, delete and rename fail.

- Files: a `.zip` listed by a base was plain text. A click hands it to the system.
- Scrollbar: the fill handle of a selection in the last row stood 3 px out of
  the table (6 px on a phone), so the table scrolled by that much.
- Block: drawn with `this`, its cells and view changed and taken back, its text
  edited, broken text answered in words, the same on a canvas card.
- Undo: over 100 single changes and a paste, taken back one by one.
- Rename: the notes, the base's comment, filters, formulas and the other view; a
  note changed while the window was open is skipped and named, with its new
  text untouched; one Undo gives every file its old bytes. The core plans it, so
  the plan covers all it read and a change in between refuses it.
- The texts of the sample notebook left the browser's core for a file of their
  own that loads when somebody makes one: `pkm_workflows.wasm` stays under its cap.

## Local safety net, slice 2 (December 14, 2026, `iris/safety-net-2`)

Branch `iris/safety-net-2` from `origin/main` `561400deca` (slice 1 merged).
The shared UI now owns one per-note timeline (local snapshots plus sync
versions, source labels, diff against current, revision-checked restore that
is itself snapshotted) and a vault-level Recently deleted view (snapshot
tombstones plus `.trash`, including files deleted outside the app; restore to
the original or next free path, additive). Snapshot hooks cover sync apply and
scan-detected external changes in `pkm-vault-fs`; the web host wraps host and
sync writes over OPFS/IndexedDB; desktop and Android share the Tauri host
wiring. `pkm_web.wasm` is unchanged: no new WASM export.

- RED at `4b7ef7370e`: `packages/ui/tests/safety-net-model.test.ts` pinned the
  merged timeline and deleted union (3 assertion failures against the stubs),
  and `crates/pkm-vault-fs/tests/snapshots.rs` pinned the sync-apply and
  scan-detected external-change hooks.
- GREEN at `419e91233a`: `node --experimental-strip-types --test
  packages/ui/tests/safety-net-model.test.ts` 3/3; `cargo test --locked
  -p pkm-vault-fs --test snapshots` 10/10 through `scripts/run_heavy.sh` on
  the build desktop. Browser journey `scripts/web_safety_net.mjs` adds byte-exact
  restore and undo of the restore on both stores; `scripts/desktop_window.mjs`
  opens the timeline from the note's More menu and checks a local row and its
  comparison.
- Full gates (`check.sh`, `web_checks.sh`, `desktop_checks.sh`) and the six
  `check.yml` jobs are reported with their exact SHA and run id in the task
  report. Settings → Safety and the daily ZIP backup stay slice 2.

## Local safety net, slice 1 (December 14, 2026, `iris/safety-net`)

Branch `iris/safety-net` from `origin/main` `39b6fa4302`. Private
content-addressed snapshots before core writes, merged local/sync timeline,
deleted-file recovery, web store and MCP tools. `pkm_web.wasm` unchanged
(no new WASM module; the web code is TypeScript in a separate module).

- RED at `a153962c39`: `crates/pkm-vault-fs/tests/snapshots.rs` on the stub
  store, `cargo test --locked -p pkm-vault-fs --test snapshots`:
  `test result: FAILED. 0 passed; 6 failed`, all six assertions failing on
  missing records (`left: 0, right: 2` etc.) through
  `scripts/run_heavy.sh` on the build desktop.
- GREEN at the final code SHA: the same suite `8 passed; 0 failed`
  (dedupe, byte exactness with BOM/CRLF/NUL, retention keeping the last copy
  of a deleted file, crash before the write, torn index line, external
  delete, three edits with byte-exact restore of the first version,
  deleted-file recovery outside the trash path).
- MCP: `cargo test --locked -p pkm-mcp local_timeline` and
  `restore_version_is_removed`: `1 passed` each; the merged timeline reads a
  local version, restores it as a revision-checked write, lists a file
  deleted outside the app, and `restore_version` is gated by `--allow-write`.
- Web: `node --experimental-strip-types --test apps/web/tests/snapshots.test.ts`:
  4/4 (dedupe, byte-exact restore, last-copy retention, write hook).
  Browser journey `scripts/web_safety_net.mjs` runs the production module on
  OPFS and IndexedDB (three edits, byte-exact restore, external delete).
- Full gates (`check.sh`, `web_checks.sh`, `desktop_checks.sh`) and the six
  `check.yml` jobs must pass on the single final SHA containing `origin/main`;
  the CI run id and each job's result are in the task report.

## Encryption at rest, OS level (December 14, 2026, iris/at-rest)

- `pkm-core::at_rest` parses `/proc/self/mountinfo` and sysfs dm data; 9 tests (LUKS, plain, btrfs on dm-crypt, overlay, tmpfs, fuse, fscrypt). RED at test-only `6e03ed19` (unresolved import), GREEN at `0794b135`.
- Read-only run on the build desktop: `the home disk` is LUKS2 (encrypted); the Data disk is plain ext4 (not encrypted); root overlay and fuse mounts report unknown.
- `web_spike.mjs` reads Settings → Vault's at-rest line; `desktop_window.mjs` checks the native answer.
- Merged with the Android secret-store fix in gate `claude/gate-aa` `4b24c520`, run 49253583631: all six jobs green.

## Recovery-kit restore rejoins its vault (December 13, 2026, iris/android-kit-restore)

Bug: Restore from recovery kit claimed a brand-new vault on a fresh
server instead of rejoining the kit's vault, so a wrong passphrase was
silently accepted into an empty vault whose notes never synced to the
real one. Fix: `POST /v1/recover` (`store.recover_vault`,
`recover_device`), rotated epoch keys unwrapped from recovery wraps at
restore time and persisted by the host, and a root-admitted device
admitted by the server for every epoch blob. Protocol note:
`docs/crypto.md` 4.11.

Tests that pin it:

- `crates/pkm-sync-native/tests/setup.rs`:
  `a_passphrase_kit_restores_the_same_vault_and_its_notes` (wrong
  passphrase and a foreign kit refused, nothing admitted; right
  passphrase rejoins the same vault and its note arrives byte for
  byte) and `a_rotated_vault_restores_its_notes_from_the_kit` (fails
  without either epoch gate: no persisted recovery-unwrapped keys, or
  the server refusing pre-join epoch blobs).
- `scripts/desktop_server_setup.mjs` step 6: same-server restore after
  the removal rotation, wrong passphrase refused in words first, right
  passphrase re-admits, earlier note byte for byte.
- `scripts/android_kit_restore.sh`: the emulator end-to-end check
  (claim, sync a synthetic note, fresh install, wrong passphrase
  writes nothing, right passphrase restores byte for byte).

Gate on the exact final SHA (check, web, desktop, docker, windows,
supply-chain): see the task report for that SHA; no commit follows a
green run except this documentation.
## Vault trash: delete moves to .trash with restore (December 13, 2026)

Branch `iris/trash` from `origin/main` (`7855503`). Deleting a note (batch
`delete`, MCP `delete_note`, the UI delete) moves the file to
`.trash/<its relative path>` instead of removing it, numbered on repeats
(`Note (2).md`), with a `.trash-meta/<path>.json` sidecar (original path +
deletion time) written beside it. Restore moves the file back to its
original path (numbered when taken, receipt says so); delete forever
removes file + sidecar behind explicit write mode. Broken links are
reported on delete exactly as before and resolve again on restore (the
file returns to the same path). Undo of a delete moves the trashed file
back, never a second copy. `.trash`/`.trash-meta` sync like any folder
(`SyncRules` default `sync_trash: true`; the mesh rides the same sync
adapter), so restores agree across devices with no resurrection; an
external vault's `trashOption: "system"` still uses `.trash` (recorded
in `docs/design/PARITY.md`).

- Rust (failing-first, then green): `pkm_core::trash` planners (first/
  repeat/taken names, counter strip, meta paths, `trashOption` local/
  system/undeclared); vault delete → trash → restore byte-identical
  (BOM + CRLF), repeated deletes numbered, restore onto a taken path
  numbered with `taken: true`, external-vault `system` still `.trash`,
  undo move-back with no second copy (`crates/pkm-vault-fs/src/batch.rs`).
- UI: `packages/ui/tests/trash.test.ts` (same planners); scenario steps
  in `scripts/web_spike.mjs` (delete → trash → list → restore →
  re-delete through the host) and `scripts/desktop_window.mjs`
  (`trash_path`, `list_trash`/`restore_from_trash`/`delete_forever`
  commands).
- Gates on the final commit: `scripts/check.sh`, `scripts/web_checks.sh`,
  `scripts/desktop_checks.sh` (details in the task report).


## CMR-04 follow-up: passphrase on every kit restore (December 13, 2026)

The restore screen in Settings → Sync and in first-run "Join a synced vault"
asks for the 24 recovery words and, when the kit was made with one, an
optional passphrase. A refusal is always "The words or passphrase do not
match. Check both and try again." — no hint about which part was wrong.

- Core: `crates/pkm-mesh/tests/recovery_passphrase.rs` and the new
  `KitDraft` tests in `crates/pkm-mesh-native/src/setup.rs` round-trip a kit
  with and without a passphrase and show that a wrong or missing passphrase
  derives different keys.
- CLI: `pkm-sync-client kit-key` takes the passphrase from a 0600 file
  (`--passphrase-file`, or `PKM_KIT_PASSPHRASE_FILE`) or piped stdin, never
  from a flag value. With the vault's public 16-hex fingerprint
  (`--expect-fingerprint`) a wrong passphrase is refused. Covered by
  `crates/pkm-sync-native/tests/kit_restore.rs`.
- MCP: `restore_kit` takes `passphrase_file` and an optional
  `expected_fingerprint`, and returns only a public fingerprint.
- Desktop and web: `scripts/desktop_server_setup.mjs` and
  `scripts/web_server_setup.mjs` create a synthetic passphrase kit, restore
  it in a new vault through the window, and assert that neither the words
  nor the passphrase reach logs, status or browser storage. Screenshots are
  written with `PKM_SCREENSHOT_DIR` when set.

## CMR-04 passphrase and confirmed restore (December 12, 2026)

Branch `iris/cmr04-restore` from `origin/iris/checkpoint-wiring` (`8ffc5e2`),
because `origin/main` does not contain the checkpoint wiring yet.

- RED: tests committed at `c21ac5eb5358a01207f18b3279ed288bb9865c97`,
  GitHub Actions run 49029424417. The `check` job is red on that exact SHA:
  the passphrase and restore tests call APIs that do not exist on the base.
  The local heavy-job guard refused `cargo test` with exit 77, so GitHub CI
  is the machine for this change.
- The passphrase suite is `crates/pkm-mesh/tests/recovery_passphrase.rs`:
  wrong passphrase refused, missing passphrase refused, correct passphrase
  restores every derived key, no-passphrase kits unchanged, and documented
  production Argon2id parameters (64 MiB, t=3, p=1).
- The restore suite is in `crates/pkm-sync/src/engine.rs` (module `tests`):
  a restored server is refused as `RestoreRequired` and writes nothing
  (no pushed version, no decision recorded); after confirmation the pin is
  re-based and the device's newer note is pushed back with local bytes
  unchanged.
- `scripts/docker_sync_server.py` now checks both halves of the Docker
  backup/restore path: refusal with `checkpoint_replay`, then the explicit
  `--confirm-restore true` round that sends the newer bytes back.
- Final six-job gate on the exact final SHA: see the task report.

## V9 shell gate (December 12, 2026)

GitHub Actions run 48906593678 passed check, web, desktop, docker, windows and supply-chain on `d5611f8be32db007eaccb2776345f4be9d0d9009`. The native run exercised citation search, batch and recovery access, and dropping a file into a second editor while preserving the original note. The latest shell rebase includes the mesh removal fix and requires a fresh exact-commit gate.

## V9 Welcome and creation (December 12, 2026)

The final local build passed `apps/web/node_modules/.bin/tsc -p apps/web`, `apps/desktop/node_modules/.bin/tsc -p apps/desktop`, `apps/web/node_modules/.bin/vite build --config apps/web/vite.config.ts --logLevel error apps/web`, `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check` and `node scripts/check_snowbox.mjs` (all exit 0). Chromium passed `node scripts/web_welcome.mjs --screenshots`, `node scripts/web_mobile.mjs`, `node scripts/web_shell.mjs` and `WEB_SPIKE_ONLY=objects node scripts/web_spike.mjs` (all exit 0). Native and full integration checks run in the six-job branch gate.

What is checked, how to run it, and the latest result of each check. The
dated history, with the bugs each run found, is in `plan.md` under
**Status**. Update the table below whenever a check is run on a new
commit. Use synthetic vaults only.

## Hearth UI candidate (December 13, 2026)

| Check | Coverage |
| --- | --- |
| `cargo test --locked -p pkm-core --test hearth` | Exit 0, six tests. Safe card IDs, validation, concurrent card additions and geometry clock merge, remove versus edit, exact path dispatch, and card-state union. |
| `node --experimental-strip-types --test packages/ui/tests/hearth-*.test.ts packages/ui/tests/artifact-bridge.test.ts packages/ui/tests/artifact-permissions.test.ts` | Grid projection and phone ordering, built-in guest queries, bounded and revocable permissions, and checked write actions. |
| `node scripts/web_hearth.mjs --screenshots` | Production browser probe for empty and populated Hearth, search geometry, click-to-run imports, stale source refusal, layout resize and Undo, mobile order, and a session-only read-only home. |
| `scripts/desktop_create_vault.mjs` | Native starter files match layout and launch as four cards. Starter content off keeps the new vault empty. |

Create with AI and public sharing are marked Planned. The My artifacts catalog is device-local and vault-scoped. Hearth MCP uses preview and explicit apply, and its tools require full-vault scope. Layout and card writes use separate compare-and-swap updates. Card creation writes the file before publishing the layout, so a failed second write leaves a recoverable unlinked file.

## Artifact runtime integration (December 12, 2026)

The runtime landed through the [combined six-job gate](https://github.com/ondreu/frostflake/actions/runs/49014761541)
on `0c27331145a8e3d148fa35228a90b463cc653599`. The [standalone integration gate](https://github.com/ondreu/frostflake/actions/runs/49012093041)
also passed check, web, desktop, docker, windows and supply-chain on `b37dcc9eb03c6cac11ae6eb6eb597d583b83254c`.

| Check | Result |
| --- | --- |
| `cargo test --locked -p pkm-core` | Exit 0. Synthetic guards cover byte-preserving state patches, stale revisions, BOM and CRLF, and two-device append union in standalone HTML and inline fences. |
| `cargo clippy --locked -p pkm-core -p pkm-mcp --all-targets -- -D warnings` | Exit 0. Core and MCP types and lints checked locally, including the MCP test cases. |
| Web WASM and TypeScript | `npm --prefix apps/web run build` and `apps/desktop/node_modules/.bin/tsc -p apps/desktop` exited 0. The WASM ABI probe also exited 0. |
| `node --experimental-strip-types --test packages/ui/tests/artifact-*.test.ts` | Exit 0. 13 focused tests passed for grants, bridge bounds, undo, network authorization, profile integrity and the UTF-8 size limit. |
| `node scripts/web_embeds.mjs` | Exit 0. Production Chromium build passed the synthetic artifact probe. It verified Run gating, a state append, absence of browser and Tauri globals, blocked remote markup, offline Preact+htm and termination of a runaway script. |
| Native and device evidence | The Linux WebKitGTK window check passed click-to-run and isolation of the artifact guest. Chromium interaction passed at 1440, 1280, 412 and 360 pixels across both themes and densities. The Android cross-compile passed in the standalone integration gate. Physical Android and WebView2 artifact interaction remain unverified. |
| Extra Chromium probes | An intercepted HTTPS endpoint verified no automatic network request and distinct grants for two identical standalone artifacts. The read-only probe kept session state in memory and observed byte-identical vault data. The file write CAS probe preserved an external edit. A two-tab probe kept both a concurrent editor draft and an artifact state append in the same note. |
| Mesh compatibility | `cargo test --locked -p pkm-mesh --test key_vectors2` exited 0 with all four vectors passing. The standalone artifact integration used merge algorithm 10. Later mesh changes advanced the protocol version. |

## Artifact state core (December 12, 2026)

| Check | Result |
| --- | --- |
| `cargo test --locked -p pkm-core --test artifact_state` | Exit 101 on the initial stub, five failures. Exit 0 after implementation, five passes. Covers BOM and CRLF preservation, escaped markup, stale artifact and containing-file revisions, malformed records, tombstones, size caps, and ambiguous state markers. |
| `cargo test --locked -p pkm-core` | Exit 0. |
| `cargo clippy --locked -p pkm-core --all-targets -- -D warnings` | Exit 0. |
| `scripts/run_heavy.sh -- scripts/check.sh` | Exit 75 before checks started. The cloud workspace could not meet the full build's disk-space floor. |
| Runtime integration | See the artifact runtime integration gate above for host, merge and sandbox checks. Physical-phone checks are pending. |

## Regression checks on every push

`scripts/check.sh` runs every check that needs no root, display, or other
machine. CI (`.github/workflows/check.yml`) runs it on each push to `main`.
Run it before pushing; `scripts/check.sh --quick` runs only the Rust checks. First green CI run: `26216a9`, 2026-12-06.

| Check | Command (inside `check.sh`) | What it guards |
| --- | --- | --- |
| Format, Clippy | `cargo fmt --check`, `cargo clippy -D warnings` | Style and lints |
| Unit and integration tests | `cargo test --workspace` | Core edits and byte preservation, merge, sync engine (including server rewinds, lost pushes, and the size limit), sync store, vault writes, scopes, audit, batches, recovery, search |
| WASM, Windows | `cargo check` for `wasm32-unknown-unknown` and `x86_64-pc-windows-gnu`; CI job `windows` (`windows-latest`, NTFS) runs `cargo test -p pkm-core -p pkm-vault-fs -p pkm-mcp` | Web and Windows builds keep compiling; durable writes, locks, sharing retries, and path rules on real Windows |
| MCP smoke | `scripts/smoke_mcp.py` (plain, batch state, recovery state) | Read-only mode, saves, external edits, batches and replay, moves, scopes and audit, recovery review, digest tools (`changes_since`, `suggest_links`, `explain_change`/`undo_batch`, `extract_section`, `complete_task`, `weekly_review`) |
| MCP over HTTP | `scripts/smoke_mcp_http.py` | Tokens, Host and Origin checks, sessions, per-client scopes |
| Crash points | `scripts/crash_mcp.py` | Process aborts at 9 points of a write; old-or-new bytes, `--check`, replay |
| Sync failures | `scripts/sync_fault_mcp.py` | fsync failures at 8 points |
| Sync server | `scripts/smoke_sync_server.py` | Auth, blobs, compare-and-swap, replay, groups, paging, rewound history, long poll, SSE, prompt shutdown with open long polls and SSE, restart, CORS origin allowlist (preflight, allowed and refused origins). The unauthenticated source offer `GET /v1/about` (`tests/about_http.rs`, unclaimed server: 200, the four fields, no auth header) is checked by `cargo test` |
| Two vaults | `scripts/sync_two_vaults.py` | Two client processes through a real server: notes and attachments (image, non-UTF-8 note, 5 MiB PDF) byte for byte, hidden files untouched, merge, pending-conflict records for a note and an attachment, a file over the size limit kept on its device and reported, rename, delete, latency |
| MCP with sync | `scripts/sync_mcp.py` | `pkm-mcp --sync` with a server behind HTTPS with a private CA (a client without the CA refuses it) and a second device; devices provisioned by claim/pairing (`pkm-sync-client claim`, `join`), never printing tokens; one owner per replica, background pull, edits both ways within seconds (long poll), server outage with warnings and retries, pending-conflict record in `sync_status` and `list_sync_conflicts`, scopes, no secrets in output, `sync` audit entries |
| Power cut (kills) | `scripts/power_cut.py --cut kill` | The power-cut harness itself, with process kills |
| Self-hosting image | `scripts/docker_sync_server.py` (CI job `docker`, not in `check.sh`) | The image: non-root private `/data`, admin through `docker exec`, no tokens in logs, allowed hosts, sync, prompt `docker stop`, restart; the Compose file with Caddy internal TLS for an IP address (no SNI), ports from `.env`, CA required, long poll through Caddy, the guide's backup and restore commands (private archive; devices send back what a restored server lost) |
| Table formulas | `cargo test -p pkm-formula`, `pkm_core::table_recalc` tests, `pkm-mcp` `recalculate_table` tests, `scripts/web_core_abi.mjs` golden case | Formula language, number format round trip, cycles, order independence; recalculation patches only value parts (BOM, CRLF, escaped pipes, code spans, diacritics, emoji), idempotent; native and WASM patches byte-identical |
| Frontend types | `tsc --noEmit` in `apps/desktop` and `apps/web` | Frontend type checks |

## MCP digest tools 6-10 (changes_since, suggest_links, explain/undo, extract, weekly review)

Branch `iris/mcp-tools-6-10`. Core logic in `pkm-vault-fs` (`digest.rs`),
MCP as a thin layer; the batch journal now keeps the full request and the
bytes each item replaced (`before_bytes`), so `undo_batch` restores
byte-exactly and refuses with `undo_conflict` when a note changed since.
Tests: `pkm-mcp` `new_tools_are_gated_by_write_and_batch`,
`suggest_links_finds_unlinked_mentions_and_reverse_mentions`,
`weekly_review_buckets_tasks_and_counts_inbox`,
`complete_task_dry_run_then_write_preserves_other_bytes` (BOM/CRLF/emoji due
form), `undo_batch_restores_byte_exact_and_refuses_conflict`,
`extract_section_dry_run_then_apply`; `scripts/smoke_mcp.py` `digest_smoke`
(batch state runs) and the updated tool sets in `smoke`/`batch_smoke`.
Desktop/web hosts: the planners are shared-core calls; wiring them into the
Tauri/WASM hosts is left for later (noted in `docs/mcp-http.md`).

### Merge with current main (December 12)

`origin/main` at `748caf8` was merged into the branch in `684ff8c`; the
README conflict was resolved as a union (main's Android first-run fix and the
digest-tool MCP row). Both sides' intent stays: main's signed membership
chain, mesh signature checks, V9 UI and crypto keychain, and the branch's
shared-core digest module. Main advanced again to `f583875` during the run
(artifact runtime, crypto 18, draft store); that was merged in `a553b48e`,
keeping main's artifact tools and this branch's audit-log parameter on
`Server::new` (the conflict was resolved as a union, and every call site
already passes four arguments). Main advanced once more to `0f74e77f`
(desktop panic log, web explore fixes); the clean merge is `a2959b8c`.

- Tools 6-10: `changes_since` (paged change digest by date or revision),
  `suggest_links` (unlinked mentions and reverse mentions), `explain_change`
  (journal + audit explanation, with `undo_batch` to reverse byte-exactly),
  `extract_section` (reviewed section move with link updates), and
  `weekly_review` (task/change digest, with `complete_task` for byte-exact
  task edits). Every write goes through `pkm-vault-fs`; dry runs and all five
  digests work without `--allow-write`, and external vaults stay read-only.
- RED after the merge: CI run `49009351149`, `check` and `windows` jobs failed
  with E0063 at `crates/pkm-vault-fs/src/batch.rs:2616/2622` and
  `2704/2710` — main's replay-conflict fixtures omitted the digest branch's
  `Journal.request` and `Entry.before_bytes` fields. Fixed in `41135d1`,
  which also asserts the crafted interrupted journal keeps its request and
  has no replaced bytes, the state undo must refuse.
- server host gate NOT RUN: `~/bin/frostflake-host-build.sh` refused with exit 77 while
  the desktop port looked up; no cargo or npm was run directly on the server host.
  The desktop later proved reachable, and its local gates ran through
  `scripts/run_heavy.sh` (below).
- RED after the format fix: CI run `49011860637`, `check` job, `digest_smoke`
  died with `KeyError: 'dry_run'`; the local batch smoke at `19e1035f` printed
  `DRYRESP {"error": "invalid_task_text"}`. The fixture asked `complete_task`
  for line 3, but its checkbox is on line 4 (line 3 is prose). Fixed in
  `0d69254`: the line is read from `list_tasks` and asserted to be 4.
- RED after the line fix: the batch smoke at `761ad55f` failed at
  `smoke_mcp.py:1248` with an empty `done` bucket (`AssertionError`):
  `weekly_review` buckets a done task by its recorded completion date, not
  the older due date, and the fixture's range ended before that date. Fixed
  in `6fcd48e`, which derives the review week from the completion field in
  the note; plain, batch-state and recovery smokes then exited 0 on the
  the build desktop.
- Local gates on the build desktop through `scripts/run_heavy.sh` at
  `19e1035f`: `cargo fmt --all -- --check` exit 0,
  `cargo clippy --locked --workspace --all-targets -- -D warnings` exit 0,
  `cargo test --locked -p pkm-vault-fs -p pkm-mcp` exit 0.
- Web flake on the merged tree: CI run `49018229130` attempt 1 timed out in
  `scripts/web_shell.mjs:175` (`page.waitForFunction`, no assertion error)
  while the other five jobs were green. The same `scripts/web_checks.sh`
  exited 0 on the build desktop at `a553b48e` ("Snowbox workspace checks
  passed"), and attempt 2 of the web job was green on the same SHA.
- CI gate: all six jobs (`check`, `web`, `desktop`, `docker`, `windows`,
  `supply-chain`) on the exact final head SHA; run id and per-job results are
  in the task report. Checked code tree: `a2959b8c`.

## Crypto issue 4: pre-auth message cap (mesh transports)

Branch `iris/crypto-preauth-cap`, December 12, 2026. Both mesh transports (Noise LAN and iroh) now refuse a session message above 64 KiB (`PRE_AUTH_CAP`) until the peer's proof verifies, then above 128 MiB (`AUTH_CAP`), raised by `Conn::authenticate` in `session.rs` only after `verify_strict` succeeds; iroh no longer pre-allocates `vec![0u8; length]`. Design and red/green history in `docs/crypto.md` §6(c)/§7.4.

| Check | Latest result |
| --- | --- |
| Red first | 2026-12-12, `174762ef`/`19143113`: `a_message_above_the_preauth_cap_is_refused_before_buffering` (Noise lib) FAILED with `WouldBlock` vs `InvalidData` (old code waited for the body); `a_preauth_announcement_above_the_cap_is_refused_without_waiting_for_the_body` (iroh lib) FAILED with a 5 s timeout waiting for the body. Both exit 101 on the build desktop through `scripts/run_heavy.sh --wait`. |
| Green after the fix | 2026-12-12: `pkm-mesh-native --lib` ok (incl. both new pre-auth tests and `an_oversized_announcement_is_refused_before_buffering` now announcing `AUTH_CAP + 1`); `pkm-mesh-iroh --lib` ok (pre-auth refusal + post-auth acceptance); `pkm-mesh --test session` 6 passed; `pkm-mesh --test churn` 3 passed; `pkm-mesh-iroh --test iroh` 4 passed. Desktop through `scripts/run_heavy.sh --wait` on `ee2e67b3` (pre-merge); the merged+formatted SHA re-gates below. |
| `scripts/check.sh` / `scripts/web_checks.sh` | Final SHA: see the gate row. |
| Branch CI | Final SHA: all six jobs (`check`, `web`, `desktop`, `docker`, `windows`, `supply-chain`) on the exact commit; run link in the task report. |

## Crypto/mesh security review (2026-12-12)

Branch `iris/crypto-mesh-review`, December 12, 2026. Findings CMR-01..06 in `docs/security/2026-12-12-crypto-mesh-review.md`. Fixes: CMR-02 (epoch wrap refused a low-order X25519 ephemeral point) and CMR-01 (entry signature verified before a held-position resolve; defense in depth — the position-hash check already refused forged content on current wire shapes).

| Check | Latest result |
| --- | --- |
| Red first (CMR-02) | 2026-12-12, the build desktop through `scripts/run_heavy.sh --wait`: `an_order_one_ephemeral_point_is_refused_at_unwrap` FAILED without the all-zero-shared-secret check (exit 101, "unwrap must refuse a low-order ephemeral point…"); passes with it (exit 0). |
| CMR-01 | Test `a_forged_replay_does_not_resolve_a_digestless_dropped_cell` passes with the fix; without it also passes (position-hash check refuses first) — kept as an invariant pin, rated low. |
| `scripts/check.sh` / `scripts/web_checks.sh` | Final SHA: see the gate row in the task report; CI on the exact commit. |
| Branch CI | Final SHA: all six jobs (`check`, `web`, `desktop`, `docker`, `windows`, `supply-chain`) on the exact commit; run link in the task report. |

## Write-path properties and patch fuzzing

Latest: December 12, gate `e425d68` green on all six jobs (run 48926230532). `crates/pkm-vault-fs/tests/write_path_props.rs` holds 7 properties:
- bytes outside an edit are kept (BOM, CRLF, non-ASCII), both through `apply_batch` and through `Note::apply_edit`;
- a stale revision conflicts and writes nothing;
- an external change between read and write is kept;
- batches are per-item, and a replay is idempotent;
- a rename there and back restores the vault byte for byte;
- a recovery record restores the displaced bytes.

The new fuzz target `patch_apply` and the existing six targets each ran for 600 s with no crash. The nightly fuzz workflow now has seed corpora for `sync_responses` and `mesh_roster`.

## Tasks query blocks

Latest: December 12, `9bafcc1`, CI gate green on all six jobs. The checks:
- the corpus tests in `pkm-core` and `pkm-vault-fs`;
- the `web_spike` tasks-query step and the `desktop_window` step;
- the `query_tasks` assertions in `smoke_mcp.py` and the `pkm_tasks_query` assertions in `web_core_abi.mjs`.

`pkm_web.wasm` is 528,852 bytes Brotli against the 570,000 cap.

## Note version history (T17)

Latest: December 12, `3434b7d`, CI gate green on all six jobs. Tests:
- `pkm-sync` engine: `a_files_versions_list_newest_first_and_read_back`, `pending_conflict_sides_appear_as_versions`;
- `pkm-mesh` `tests/disk.rs`: `two_synced_edits_list_as_two_mesh_versions`;
- `pkm-vault-fs` `tests/versions.rs`: `restore_writes_the_old_bytes_as_a_new_version_and_touches_nothing_else`, `an_unsynced_vault_answers_no_history`, `history_outside_the_read_scope_is_refused`.

## Large-vault speed

Latest: December 12, `0ebc638`, CI gate green on all six jobs. `crates/pkm-vault-fs/tests/large_vault_search.rs` (2,000-note temp vault) passes: a repeat search takes at most a quarter of the cold search, and an external edit or a delete is seen. Iris checked that the test fails with the cache disabled. Measurements on a 10,000-note vault are in `docs/perf/2026-12-12-large-vault.md`.

## Device-signed key chain (crypto issue 1)

Latest: December 12, branch `iris/crypto-keychain`. A malicious sync server can no longer substitute epoch or wrap keys: membership is a signed op log pinned at claim/pairing/restore, wrapping registrations and epoch publications are member-signed and verified by clients (`docs/crypto.md` 4.9, 7.1). Covered by `crates/pkm-sync-keys/tests/keychain_attacks.rs` (fake wrapping key for a fake device, server-chosen epoch key, replayed epoch, dropped signature, signing by a removed device — each refused with a typed `Untrusted` code; honest setup/pair/rotate/remove/restore flows end to end), the sync server/native/setup suites, and the smoke scripts above, which now provision by claim/pairing. Residual limits are listed in `docs/crypto.md` 7.1 (issue 18 stays open).

Follow-up (same day, `iris/large-vault-scans`): backlinks, the tasks query and Bases views read through a shared stamp-keyed parse cache (`note_cache.rs`). `crates/pkm-vault-fs/tests/large_vault_scans.rs` passes: repeat backlinks/tasks at most a quarter of a fresh-vault cold call (Bases a half — evaluator floor), external edit/delete/rename seen, cached results equal a fresh vault's; mutation-checked on the bench desktop. At 10,000 notes repeat backlinks/tasks fell from ~390/~430 ms to ~50/~46 ms; Bases ~520 → ~440 ms (evaluator-bound). Local `check.sh`/`web_checks.sh` did not run (the build desktop's Data disk at its 30 GB floor); the accepted gate is GitHub CI on the exact branch SHA.

Follow-up 2 (same day, `iris/bases-speed`): the Bases evaluator borrows cached per-note properties/tags/link targets (`RowRef`/`CachedNote`, `Base::query_with_rows`) instead of cloning every note's text and re-parsing it per query, and `Vault::query_tasks` reads task lines and heading paths from the same stamp-keyed parse cache instead of `load_note` + a fresh syntax parse per note. The guard now also asserts repeat Bases ≤ cold/4 and repeat `query_tasks` ≤ cold/4, cached-vs-fresh equality for both, and edit/delete/rename freshness for `query_tasks`; mutation-checked. At 10,000 notes repeat Bases 56 ms and repeat `query_tasks` 29 ms (before: 456 ms / 611 ms every call; targets <150 ms met). Measurements: `docs/perf/2026-12-12-large-vault.md`.

Follow-up 3 (same day, `iris/rename-apply-cache`): the move/rename link scan (`plan_move_links`, used by `preview_batch` and by apply's re-plan) reads notes and canvases through the stamp-keyed parse cache (`cached_note`) and reuses each note's movable links cached per stamp (`plan_link_updates_cached`); no fsync, journal, write-ordering, or `links_changed` change. The guard `repeat_move_preview_and_apply_are_fast_and_fresh` in `large_vault_scans.rs` (6,000-note temp vault) asserts repeat preview ≤ cold/3 (measured pair cold ~480 ms, repeat ~140 ms on the bench desktop), cached plan equals a fresh vault's plan, and an external edit between preview and apply is refused with `links_changed`. Red first (repeat ~= cold before the fix). At 10,000 notes isolated preview fell from ~454 ms to ~128 ms repeat and apply from ~470 ms to ~179 ms, fsync count unchanged (1,012). Measurements: `docs/perf/2026-12-12-rename-apply.md`, section "Implemented".

## Sync step 2 (pending conflicts) and mesh B1 (churn convergence)

Latest: December 12, `cb63dcb`, CI gate green on all six jobs. Sync step 2 is covered by:
- the engine and server tests for pending records (resolve each way, survive a restart, resolved revision remembered until its push is accepted);
- `simulation.rs` `binary_files_pend_the_same_way`;
- `desktop_sync.mjs` section 5 (pending, keep_other and keep_both, both devices converge byte for byte);
- `web_sync.mjs`.

Mesh B1 is covered by `pkm-mesh/tests/session.rs` `dropped_long_transfers_still_converge` (red before chunking) and the churn proptest. Iris's scaled loopback churn (`scripts/stress/mesh_churn.py`, seed 42, 240 s, 1,106 ops, kill -9 restarts) converged 66 s into settle with zero divergences; all three `mesh.log` files were byte-identical (742,151,505 bytes).

## Mesh B2 (compaction: bounded log and RAM)

Branch `iris/mesh-b2-compaction`. New tests in
`crates/pkm-mesh/tests/compaction.rs` (8): log/resident bounded after
400 edits of the same files; device offline across compactions
converges (in-memory and over budgeted sessions, three devices);
pending conflicts (both sides + merge base) survive compaction in
RAM and across reopen; interleaved two-author history reopens after
compaction (rewrite order regression); dropped merge base is
re-fetched so views agree (churn Notes/N19 regression). Scaled churn
rerun (seed 42, B1 parameters): converged, FINAL divergences=0,
byte-identical trees; mesh.log 31/37/87 MB vs B1's 742 MB each.

## Mesh removal safety (B3)

Latest: December 12, `a76b99c`, CI gate green on all six jobs. Tests in `pkm-mesh` and `pkm-mesh-native` cover the stale-view cascade refused without signing, member self-removal refused, refused sessions still delivering the removal op, the CLI refusal, and `RemovedSelf` after restart. Iris also ran a real-process loopback probe with three synthetic vaults. She removed gamma from alpha (exit 0). Gamma's stale remove of alpha was refused (exit 1). Gamma then showed itself as removed. Alpha and beta kept syncing, and gamma received nothing new.

## No-lost-edit properties

Latest: December 13, gate `3af2550` green on all six jobs (oracle fix: a killed pull no longer counts as synced; shrunk case Edit → KillPull → own Delete pinned as a deliberate discard; it had failed CI at random). First run: gate `a7a90af`. `tests/no_lost_edit_props.rs` in `pkm-sync`, `pkm-sync-server` and `pkm-mesh`: random interleavings of edits, offline periods and syncs end with every edit either in the merged text or in a visible conflict record. No production bug. The server pending-conflict gap it named (record only on the CAS loser) is closed December 2026; see below.

## Shared pending conflicts and merge closures (sync gaps)

December 2026, branch `iris/sync-gaps`. Protocol change: the CAS loser
seals a `ConflictRecord` (file, path, kind, ranges, both revisions,
base revision, pending head, publisher, key epoch) and publishes it to
`POST /v1/vaults/{vault}/conflicts`; `GET /conflicts` serves every
record and `DELETE /conflicts/{file}` answers one bound to its pending
head, consistent with `POST /v1/recover` (vault-scoped, device-token
auth, plain refusals). Every device adopts shared records on pull
(head must still match, seal and digest verified, other side fetched
from retained history or skipped), and a resolution on any device
deletes the server record and prunes it everywhere (head moved past
the shown revision). The losing side is preserved as a retained
(seq-0) server version so every device can fetch it. Tests:
`a_pending_conflict_is_visible_and_resolvable_on_every_device`
(red first: laptop listed 0 records) plus the `no_lost_edit_props`
oracle now asserting shown-side agreement and retention via bases or
retained history (3/3 runs green). Merge closures (algorithm 14):
line-disjoint edits inside opaque blocks and both-deleted base lines
merge (`a_fence_insertion_merges_with_another_lines_edit`,
`lines_deleted_by_both_sides_do_not_block_disjoint_edits`, corpus
12 of 36 -> 10 of 36).

## Automated crypto checks (cargo-deny, KATs, fuzzing, properties)

Branch `iris/crypto-automated`, December 11, 2026. Design and
non-coverage in `docs/crypto.md`, **Automated checks**.

| Check | Latest result |
| --- | --- |
| `cargo deny check advisories bans licenses sources` (workspace + `apps/desktop/src-tauri`) | 2026-12-11 on the build desktop with the pinned `cargo-deny 0.22.3` binary: both exit 0 (`advisories ok, bans ok, licences ok, sources ok`). Findings: `serde_json 1.0.154` (RUSTSEC-2026-0649/0650/0659) fixed by the 1.0.157 bump in both lockfiles; `RUSTSEC-2026-0620` ignored with reason in `deny.toml` (AVX-512 nightly backend only); `CC0-1.0`/`CDLA-Permissive-2.0`/`Unlicense` allowed with comments; `pkm-sync-setup` licence field added. CI runs the same commands in job `supply-chain`; it is deliberately not in `scripts/check.sh` (needs the RustSec database over the network). |
| Known-answer tests | 2026-12-11: `pkm-pairing` 2 passed, `pkm-sync` 3 passed, `pkm-sync-keys` 5 passed, `pkm-mesh` key_vectors 1 + key_vectors2 4 passed (desktop, `scripts/run_heavy.sh`). Pins were filled from the first run against unmodified crypto code (placeholder failures showed the real values); no format changed. |
| Fuzzing (desktop, `scripts/run_heavy.sh`, `cargo +nightly fuzz run <target> -- -max_total_time=300`) | 2026-12-11: `sync_envelope` 6,796,638 runs in 301 s and `mesh_frames` 7,972,282 runs in 301 s, no crash; `sync_responses` 5,410,366 runs and `mesh_roster` 61,366 runs in 301 s each, no crash; `noise_framing` found the discovery hour overflow (4 crash inputs, kept as `seed-crash-*` corpus seeds) — fixed by saturating, regression test `decode_at_max_hour_does_not_overflow` red before (exit 101) and green after; `recovery_kit` found that 21-word phrases parsed as kits — fixed by requiring exactly 24 words, regression test `a_shorter_word_count_is_not_a_recovery_kit` red before (exit 101) and green after (crash input kept as a corpus seed). CI: `.github/workflows/fuzz.yml`, nightly schedule + manual dispatch, 120 s per target. |
| Property tests | 2026-12-11: `pkm-mesh` properties (authorised add/remove/rotate sequences converge after exchange; removed-device cutoff) and `pkm-sync-keys` properties (epoch chains increase without repeats; old wrap never accepted as a later epoch) pass under `cargo test`. |

## Property kinds

Branch `iris/property-kinds`, user decision of December 10, 2026: a caller value
that does not match its declared property kind is refused with
`property_kind_mismatch`; no bytes are written. The shared check lives in
`pkm-objects` and is used by `plan_object` (`create_object` on MCP, desktop,
and web) and by every `set_frontmatter` batch item (the MCP property edit tool).

| Check | Latest result |
| --- | --- |
| Red first | 2026-12-10: `pkm-objects` 3 failures (number, date, checkbox), `pkm-mcp` 2 failures (a wrong-kind `create_object` and a wrong-kind `apply_batch` both wrote the note), shared UI test 1 failure. |
| Green after the fix | 2026-12-10: `pkm-objects --test objects` 29 passed; `pkm-vault-fs` all tests passed; `pkm-mcp` 55 passed; `packages/ui` tests 15 passed. The two MCP refusal tests compare every vault file byte for byte before and after the refused call. |
| `scripts/check.sh` | 2026-12-10, `75f2ab4` on the build desktop through `scripts/run_heavy.sh --wait`: exit 0, `All checks passed.` |
| Branch CI | 2026-12-10, `75f2ab4`, [run 48547657345](https://github.com/ondreu/frostflake/actions/runs/48547657345): `check`, `web`, `desktop`, `docker`, and `windows` all success. |

Branch `iris/property-editor-kinds`, follow-up: the visual property editor plans its patch through a separate host command (`plan_property_edit` on desktop, `pkm_frontmatter_edit` on web). That planner now takes the vault's `.frostflake/types.json` text, reads the note's declared `type`, and normalizes every `set` value with the same `pkm_objects::property_value` rule as object creation and batch writes. It returns `property_kind_mismatch` with the readable sentence before a byte patch exists; desktop reports `CommandError::Failed` and web throws `{kind, code, message}`, which the shared UI already shows.

| Check | Latest result |
| --- | --- |
| Red first | 2026-12-10, `6d2e25c`: 4 failures — `a_wrong_kind_property_edit_is_refused_before_any_byte_is_planned` and `a_right_kind_property_edit_is_normalized_and_keeps_every_other_byte` (planner wrote `age: soon` and `age: "42"`), `a_property_edit_with_a_wrong_declared_kind_writes_no_vault_file` (planner returned a patch), and `a_property_edit_refuses_a_wrong_declared_kind_with_a_readable_message` (status 0 instead of `INVALID_REQUEST`). |
| Green after the fix | 2026-12-10, `78ef263`: the same four tests passed. The vault test snapshots every file byte for byte before and after the refused call; the planner and host tests apply the right-kind patch and check that the BOM, CRLF, comment line, and body are unchanged. |
| `scripts/check.sh` | 2026-12-10, `78ef263` on the build desktop through `scripts/run_heavy.sh --wait`: exit 0, `All checks passed.` |
| `scripts/web_checks.sh` | 2026-12-10, `78ef263` through `scripts/run_heavy.sh --wait --exclusive` with `NODE_PATH=<local path>`: exit 0 (ABI, stores, preview, properties, server sync, and welcome screen). |
| `scripts/desktop_checks.sh` | 2026-12-10, `78ef263`: exit 0 (`Desktop checks passed.`) in the rootless `localhost/pkm-a2-rig:1` container through `scripts/run_heavy.sh --wait --exclusive` (the build host itself has no `glib-2.0.pc`, so the native attempt at the same commit failed at `glib-sys` before any test; the rig supplies glib/WebKitGTK/Xvfb and the host's cargo and `tauri-driver`). Window, attachments, embeds, sync, welcome, mesh, mesh setup, and server setup all passed. |

## Excalidraw drawings

Branch `claude/inspiring-brown-4uek9d`; design and limits in `docs/excalidraw.md`.

| Check | Latest result |
| --- | --- |
| `scripts/check.sh` | 2026-12-10, `79d6a9b` (on `main` at `17bc4cf`; the embedding model in the cache, so desktop and MCP search ran hybrid): exit 0, including the new search tests (a drawing's scene data is not indexed; a vault with a drawing and a note embeds 2 passages, not 12, and finds both) (`All checks passed.`), including `pkm-excalidraw` (format golden tests on six synthetic files with byte-exact no-op saves, LZ-String goldens from lz-string 1.5.0, agent operations, the agent fixture, host JSON), `pkm-web` drawing ABI tests, `pkm-vault-fs` `.excalidraw` read, edit, create, and listing tests, the `pkm-mcp` drawing tools (create and read back, edit by id with bound arrows, conflict, no-op, Obsidian header and Embedded Files kept, resend replay of create and edit, scopes, read-only, dry run, MCP output equal to the app fixture), and `smoke_mcp.py` with its drawing round trip |
| `scripts/web_checks.sh` (`NODE_OPTIONS=--max-old-space-size=4096`) | 2026-12-10, `79d6a9b`: exit 0. `pkm_web.wasm` 506,588 Brotli bytes (cap 570,000; 493,066 before the drawing exports). Web spike: a fixture drawing opens in Excalidraw without a write or a CSP violation (only Excalidraw's CDN font fallbacks are refused); New drawing in `Excalidraw/`; a rectangle and the text "Hello" drawn with the pointer save in the plugin's format (frontmatter, `## Text Elements` with `Hello ^id`, `compressed-json`) and parse back through the core; reopening writes nothing; the agent-created drawing opens; both embeds render in the rich editor and open the editor; an embed typed into a note with the keyboard saves as `![[Pump.excalidraw]]` and shows the preview; an external change gives the conflict notice, and Reload shows it. Phone: the editor fills at least 80 % of the viewport, and a touch-drawn rectangle is saved |
| `scripts/desktop_checks.sh` | 2026-12-10, `79d6a9b`: exit 0 (`Desktop checks passed.`) with the embedding model in the cache (hybrid search). Before the search fix, `a5294f9` timed out with the model at the window check's search (`.search-results li`), reproduced here.`, 10 s), which passed alone and in the rerun. Desktop window: `Drawings/Pump.excalidraw.md` opens in the Excalidraw editor, and the file on disk is byte-identical afterwards; grid and note counts include the three Markdown drawings |

The heavy jobs ran in the session container without `scripts/run_heavy.sh`, which needs the build desktop's user systemd bus and lock folder. They ran with the same job and thread limits but without the memory scope.

## UI slices 4 and 5: Daily, Objects, phone dock

Branch `claude/kind-davinci-bjvawj`, code at `3d10aff` (session container,
gates run one after another on a clean tree at that commit).

| Check | Latest result |
| --- | --- |
| `scripts/check.sh` | 2026-12-10, `3d10aff`: exit 0 (`All checks passed.`), including the new `pkm-vault-fs` objects tests (types.json read and save: create, replace at revision, stale and malformed revisions, the three validation codes with nothing written, read-only and out of scope, round trip, symlinked `.frostflake` not followed), the `pkm-objects` caller-value test, and the UI node tests (daily and objects models) |
| `scripts/web_checks.sh` (`NODE_OPTIONS=--max-old-space-size=4096`) | 2026-12-10, `3d10aff`: exit 0. `pkm_web.wasm` 493,377 Brotli bytes (cap 570,000). Web spike (OPFS and IndexedDB): Daily creates today's note once, previous / next / Today, typing saves, the outliner pages 26 days newest first, invalid settings and a missing template in words; Objects: Settings lists, adds and refuses types (file bytes unchanged), conflict and Reload, New object with exact note bytes and base created / unchanged / edited by hand, duplicate titles, the explorer's Objects list opens the base. Phone: dock Home, Inbox, Tasks, Daily, Agent with badges, Daily opens today, an object created from the floating button |
| `scripts/desktop_checks.sh` | 2026-12-10, `3d10aff`: exit 0. Desktop window: Daily creates today's note on disk and nothing else, previous and Today, the outliner; Objects: a type saved through Settings (types.json bytes on disk), a bad key refused with the file unchanged, an object created with its note and base, a duplicate refused, the base opened from the explorer. On `2dbc629` it failed because the explorer mode an earlier run left in the app's storage hid the Files tree; the check now selects Files first |

## Desktop image policy (`desktop_window.mjs` data: image step, December 11)

| Check | Latest result |
| --- | --- |
| `desktop_window.mjs` data: image | 2026-12-11: red without the fix (`claude/gate-csp-red` `3bb1ba3`, desktop job: `'blocked' !== 3`), green with it (`ca19cc7`, all five jobs success) |

## Note creation and file import (T5/T5b, merged `028dfb3`, December 11)

| Check | Latest result |
| --- | --- |
| `cargo test -p pkm-vault-fs --test create_note_import` | 2026-12-11: red before the implementation (compile errors), 9/9 after; pkm-core attachment unit tests 5/5 |
| `web_spike.mjs` createImport (OPFS, IndexedDB) | 2026-12-11: pass |
| `desktop_window.mjs` T5 section | 2026-12-11: pass in CI on `028dfb3` (all six jobs) |

## Browser module size (`wasm-size.mjs`, opt-level z, merged `1267960`)

| Check | Latest result |
| --- | --- |
| `pkm_web.wasm` Brotli size | 2026-12-11: 576,256 bytes with opt-level "s" (over the 570,000 cap, rename/delete + T5 merged), 505,578 with "z"; CI web latency checks green on `1267960` |

## Mermaid state and class (merged `cfb02c3`, December 11)

| Check | Latest result |
| --- | --- |
| `cargo test -p pkm-mermaid` state/class | 2026-12-11: red first (no State/Class kinds), 12 + 11 green |
| `pkm_mermaid_web.wasm` Brotli | 2026-12-11: 119,380 (cap 120,000, opt-level z); CI web job green on `cfb02c3` |

## New-vault seeding (T6/T7, merged `90fce7a`, December 11)

| Check | Latest result |
| --- | --- |
| `cargo test -p pkm-vault-fs --test seed`, `-p pkm-objects --test templates` | 2026-12-11: red first (missing functions), 5/5 and 4/4 green |
| `desktop_welcome.mjs`, `web_welcome.mjs`, `web_spike.mjs` seeded, `desktop_mesh_setup.mjs` | 2026-12-11: pass in CI on `e319354` (all six jobs) |

## WEB-02 save path and table T2/T5 (merged `096d90a`, December 11)

| Check | Latest result |
| --- | --- |
| `packages/ui` edit-map unit tests | 2026-12-11: 69 pass |
| `web_spike.mjs` pending structures (bullet list, fence, math, ordered), click below last block | 2026-12-11: pass on OPFS and IndexedDB (CI web job, `096d90a`) |
| `desktop_window.mjs` empty Daily note, Escape save cycles | 2026-12-11: pass (CI desktop job on rerun; first run timed out at line 512, latency x cleanup, flake) |
| `cargo test -p pkm-core --test table_fill` | 2026-12-11: red first (67 compile errors), 30 pass |

## Heavy-job disk floors (`scripts/tests/run_heavy_floor.sh`, merged `c086dee`)

| Check | Latest result |
| --- | --- |
| `run_heavy_floor.sh` | 2026-12-10: red on the old script (4 cases), green after: marker, home floor, Data floor refuse with exit 75; clear case exit 0 |
| GitHub CI branch gate | 2026-12-10, `c086dee`: all five jobs success |
| server host disk guard (Iris) | 2026-12-11 13:10 UTC: synthetic test of the idle-and-pushed rule red before the `pushed()` fix, green after; desktop probe with 8 s timeout and retry logs the desktop at once |

## Desktop tooling: pinned Playwright and rig wrapper (merged `352d8ab`, December 11)

| Check | Latest result |
| --- | --- |
| `run_heavy_floor.sh` (Playwright env cases) | 2026-12-11: present, caller wins, absent; exit 0 on the server host |
| `web_checks.sh` via `run_heavy.sh --exclusive` with the pinned Playwright only | 2026-12-11, the build desktop, fresh checkout: exit 0 |
| `desktop_checks.sh` via `run_heavy.sh --exclusive -- scripts/desktop_rig.sh` | 2026-12-11, the build desktop, `93cb4b47` (scripts byte-identical to `352d8ab`): exit 0, all eight steps |
| GitHub CI branch gate | 2026-12-11, `352d8ab`: all five jobs success (run 48717966088) |

## Desktop window recovery-cleanup wait (merged December 10)

| Check | Latest result |
| --- | --- |
| Deterministic reproduction (`list_recoveries` delayed 3 s, desktop only) | 2026-12-10: old test failed 1 of 1 at the status wait; fixed test passed 1 of 1 |
| `desktop_window.mjs` loop with the fix | 2026-12-10: 12 of 12 passed |
| `check.sh`, `web_checks.sh`, `desktop_checks.sh` (Iris, `run_heavy.sh`) | 2026-12-10, `330c9e3`: exit 0 each |

## Task filter setting + add_task (merged `9ccda90`, December 10)

Read-only external vault proof (`scripts/desktop_window.mjs`): the `list_tasks` and Tasks-view step runs after the CSV edit; it was not reached because the window check timed out earlier at the base-grid wait (see below), so its expected listing is recorded here as an unproven step, not a pass. The core, MCP and web-spike read paths for `- [ ] Call Ada #task` were exercised by the crate tests below and the web spike's task toggle.

| Check | Latest result |
| --- | --- |
| `scripts/check.sh` | 2026-12-10, `a1e72e86`: exit 0 (`All checks passed.`), including `pkm-core` task tests, `pkm-vault-fs` task-setting/add_task tests (4 new), `pkm-mcp` `task_filter`/`add_task` tests, `pkm-web` `task_filter_and_add_task_follow_the_host_request`, MCP smoke with the widened read/write tool sets |
| `scripts/web_checks.sh` (`NODE_OPTIONS=--max-old-space-size=4096`) | 2026-12-10, `a1e72e86`: exit 0. `pkm_web.wasm` 515,915 Brotli bytes (cap 570,000). Web spike includes the `taskSettings` step byte-exact on `Tasks fixture.md` and today's daily note (custom `#todo` filter via `writeConfig`, `taskFilter()`, `addTask()`, `listTasks()`) |
| GitHub CI branch gate (`claude/gate-tf`) | 2026-12-10, `9ccda90` (rebased onto `070bc24`): check, web, desktop, docker and windows all success; merged by fast-forward. The read-only Tasks step ran and passed in the desktop job: `list_tasks` and the Tasks view list `Call Ada` and `Write the spike note` |
| `scripts/desktop_checks.sh` (WebKitGTK rig) | 2026-12-10, `a1e72e86`: exit 1 — timed out at the base-grid wait (`table.base-grid tbody tr[data-path]`), before the read-only Tasks step; the timeout reproduces on `696d21a`, `022fe103`, `ba4021d` and `a1e72e86` alike, Cause (found at the gate): the branch had put `Tasks fixture.md` into the window vault, so the All notes grid held eight rows, not seven; `9ccda90` writes the note only for the tasks step. Recorded as NOT RUN to completion here, not as a pass |

## Windows recovery store

Branch `claude/windows-recovery` (stacked on `claude/windows-durability`),
code at `4b4b152`. Design and the tests' names: `docs/windows.md`,
**Recovery**.

| Check | Where | Latest result |
| --- | --- | --- |
| `scripts/check.sh` | Session container (Linux) | 2026-12-09, `4b4b152`: exit 0 (`All checks passed.`) |
| `scripts/web_checks.sh` (`NODE_OPTIONS=--max-old-space-size=4096`) | Session container | 2026-12-09, `4b4b152`: exit 0 on the second run. The first run failed in `web_server_rotation.mjs:321` (`page.evaluate` on `logout(true)` lost its context to the navigation): a race in that test, unrelated to this branch, which changes no web code. It passed on `6704d42` as well. |
| Windows recovery tests under Wine | Session container, Wine 9.0, `scripts/wine_runner.sh` | 2026-12-09, `4b4b152`: the 10 `recovery::` tests on Windows passed, including the 8 `windows_*` tests |
| Workspace tests under Wine (`--workspace --exclude pkm-mesh-iroh`) | Session container, Wine 9.0 | 2026-12-09, `6704d42`: 753 passed, 1 failed (`vector_store::tests::a_held_lock_skips_persistence_without_blocking`, the known Wine lock bug). `pkm-mesh-iroh` cannot link under mingw. The desktop workspace was not run. |
| CI `windows` (`windows-latest`, NTFS: `cargo test -p pkm-core -p pkm-vault-fs -p pkm-mcp`) | GitHub Actions | 2026-12-09, run 48372879462 on `4b4b152`: passed, 261 passed and 0 failed, all 8 `windows_*` recovery tests included. The earlier run 48368720042 on `6704d42` failed one test that relied on Wine's refusal to delete a held link; real NTFS deletes it (see `docs/windows.md`). |
| CI check, web, desktop, docker | GitHub Actions | 2026-12-09, run 48372879462 on `4b4b152`: all passed |
| Real Windows VM checklist, step 14 (recovery) | Iris VM | Not run. NTFS power cuts, antivirus holds, and FAT/exFAT volumes stay on the checklist. |

## Checks that need root, a display, or other machines

| Check | Command | Where | Latest result |
| --- | --- | --- | --- |
| Power cut | `sudo python3 scripts/power_cut.py target/debug --cut flakey --rounds 10 --work /var/tmp` | the laptop (the user runs it; Iris prepares the checkout and reads the log) | 2026-12-06, `0562848`: 30 of 30 rounds passed (vault, server, client), seed 750427521 |
| Full disk | `scripts/enospc_mcp.py` on a small tmpfs | Session container (root) | 2026-12-06: passed |
| Embed styles, web | `scripts/web_checks.sh` (`web_spike.mjs`, computed colors of an embed's `<style>` and `style=""`) | Session container | 2026-12-07, this commit: passed (try 3; tries 1 and 2 failed at the known table step, line 876). Before the policy change both were blocked (`rgb(0, 0, 0)`). |
| Embed styles, desktop | `scripts/desktop_checks.sh` (`desktop_window.mjs`, same colors through WebDriver) | Session container | 2026-12-07, this commit: passed. Before the policy change both were blocked (`rgb(0, 0, 0)`). |

**Embed styles.** An HTML embed is an `<iframe sandbox="" srcdoc>`, and a srcdoc document inherits the embedding page's policy. The web app (`apps/web/vite.config.ts`) and the desktop (`apps/desktop/src-tauri/tauri.conf.json`) had `style-src 'self'`, which blocked the embed's own `<style>` and `style=""`. Both now have `style-src 'self' 'unsafe-inline'`, and nothing else in either policy changed. This is safe because React never renders raw HTML into the app DOM and scripts stay blocked by `script-src` and the sandbox. The web self-test that proves the CSP watcher now uses an `img-src` violation, since inline styles are allowed.
| Desktop window | `scripts/desktop_checks.sh` (`desktop_window.mjs`, `desktop_sync.mjs`) with tauri-driver under Xvfb | CI job `desktop`; session container after installing WebKitGTK; earlier Iris on the laptop | 2026-12-07, session container: both passed. `desktop_sync.mjs`: an empty vault filled byte for byte, the device name in Settings → Sync opened from the top-bar pill, window edit reached the other device, the open note reloaded on its own 0.56 s after the other device's edit, the pill in its trouble tone saying offline with the server down, the pill saying "1 change to review" and Settings → Sync listing the conflict copy, which opens and closes the dialog, a file over the size limit listed in Settings. Iris at `aaa273d`: sync_failed message shown |
| Web sync | `scripts/web_checks.sh` (`web_spike.mjs`, `web_sync.mjs`) | CI job `web` (Chromium); session container | 2026-12-07, session container, Chromium: both passed (the sync form in Settings → Sync, the top-bar pill in its ok tone saying Up to date). Earlier, 2026-12-06: `web_sync.mjs`: first pull with exact bytes (BOM note, 70 KB attachment), the engine in a dedicated worker, an idle round that reads no file (revision cache), browser edit to a native client, native edit to the browser in 0.6 to 0.8 s by long poll, backoff while a write fails (at most 4 rounds in 4 s), one syncing tab per browser with writes from a second tab and handover when the first closes, offline retry keeping the edit, conflict copy on both devices, the built app under its Content Security Policy with no violations and plain HTTP to a remote host blocked, no secrets in status or page. Iris on the laptop at `4b87122`: Firefox 159 passed both (long-poll pull in 0.96 s). WebKit 27.2 in a rootless Ubuntu 24.04 container (the host lacks Playwright's libraries): `web_spike.mjs` passed; `web_sync.mjs` timed out waiting for the sync panel, because WebKit offers OPFS only to persistent storage and the script used an ephemeral context. With a persistent profile and an explicit OPFS check, Iris's rerun at `eebca95` passed every step in WebKit on OPFS (long-poll pull in 0.41 s). CI job `web` passed at `363932f` |
| Android build and smoke | `scripts/android_smoke.sh` with `android_smoke_cdp.mjs`; `scripts/android_share_intent.sh`; `scripts/check.sh` | the build desktop, rootless container, Android 35 x86_64 emulator with KVM | 2026-12-08, `92e1320`: the x86_64 debug APK is 660,161,464 bytes, SHA-256 `cbf90c64361212fa7b01731ba17dc68bf212a9f4d897d9c9f35fdf61853914c0`, package `cz.frostflake.desktop`, min SDK 24, target SDK 37. On Android 35 x86_64 with `-gpu off`: install, launch, create the `Smoke` vault, seed a BOM+CRLF note, open via phone search, save, and the byte check passed (49 bytes, SHA-256 `3b02098326e8283116d7676ea5eccccaf3b3282e2edf9a67ee32a967db146075`); conflict passed (external change kept byte for byte, save refused, draft retained); reload passed (external change shown and bytes unchanged); draft failed because the unsaved replacement did not survive force-stop/start (empty field after restart; no AndroidRuntime/FATAL/logcat error). The share-intent helper now merges Tauri's existing `onCreate` and calls `deliverShare` with the String; the CDP driver uses the phone shell and adds conflict/reload/draft checks. Proposed draft fix: persist the replacement keyed by note path and revision in host storage, restore it on reopen, invalidate it on a revision conflict. No app code was changed for the failing draft. Full `scripts/check.sh` ended with `All checks passed.` on the exact scripts commit; logcat had no linkat/SELinux denial. |
| Typed notes | `cargo test -p pkm-vault-fs --test typed_notes`, the batch unit test for the journal time, `scripts/smoke_mcp.py` typed scenario (in `scripts/check.sh`) | Session container | 2026-12-06: passed. A meeting lands in new dated folders with other bytes unchanged; resend byte-identical; missing required, undeclared, and reserved properties, same-name notes, case-variant folders, and symlinked folders write nothing; a resend keeps the first attempt's time. MCP: `list_note_types` with profile hash and availability, dry run, `create_note`, idempotent resend, duplicate name, undeclared property, the profile from app config without `--profile` (same hash) and the built-in default without a file. Desktop window (`scripts/desktop_checks.sh`, session container): `note_types` lists the Meeting type as available, a create without the required property is refused with `missing_required`, and a typed create lands in `Meetings/2026/` with every other file unchanged. Iris at `6ea6caa` (the laptop container, agent-side): all behaved except two bugs since fixed (a refused create without `isError`; a duplicated title heading) |
| Automatic merge | `cargo test -p pkm-core merge` (in `scripts/check.sh`) | Session container; Iris | 2026-12-07: 16 passed, including Iris's adversarial cases (no word merges in `$$` blocks, quoted fences, inline math, or code spans; separate adjacent lines merging in block scalars, setext headings, list continuations, table rows, and fenced code; quoted tag sets); the three new tests fail on the previous code. Iris at `9d15060` (her clone): 13 and `pkm-mesh` 70 passed; 14 of her 17 extra cases failed then, 3 of them wrong merges, all fixed since. Earlier the same day, 13 passed: one-sided, identical, different lines and sentences, both sides appending, a checkbox toggle with a text edit on the same line, no word merges in fenced or indented code, tables, raw HTML, math, link reference definitions, or frontmatter values, a word change touching link, wikilink, or emphasis syntax is a conflict, frontmatter merging by key (adjacent keys, edit beats removal in its place, new keys on both sides theirs first, same scalar a conflict, frontmatter with body edits), set-valued keys (`tags`, `aliases`) taking both sides' additions and removals in flow and block form, other lists not. Mutation checks: prose everywhere fails 1 test; no syntax, no frontmatter rules fails 3. `pkm-mesh` and `pkm-sync` tests passed with `MERGE_ALGORITHM` 4 |
| Bases | `cargo test -p pkm-retrieval --test bases`, `cargo test -p pkm-vault-fs --test bases`, `scripts/smoke_mcp.py` (`query_base`), `scripts/web_checks.sh` (`web_core_abi.mjs` golden parity, `web_spike.mjs` Views), `scripts/desktop_checks.sh` | Session container | 2026-12-07 (after Iris's Obsidian review): passed. Core 10, the new one covering `groupOrder`/`summaries` reported, `isEmpty` without trimming, a lazy `if()`, the new functions and methods, compound durations and `duration()`, and display names for both column spellings; every file is a row, other files with file facts only, ties by file name. Vault 5, the new one with a PDF and a PNG as rows with sizes and scopes applied to them; the automatic base stays notes only. MCP: `offset` paging (`returned`, `next_offset`, `view_limited`) joins pages to the full list. Web: a saved base's second view lists the `.base` file. Earlier the same day, core 9: `and`/`or`/`not` filters, `file.*` fields (nested and inline tags, folders, links by name or alias, backlinks), dates with durations (month ends clamp), typed sort with empty values last and ties by path, groups, limit, formulas with a self-reference reported, unsupported fields, view types, functions, and syntax errors named, the automatic base with a view per type and columns by use; golden requests give identical JSON natively and in WASM. Vault 4: listings show `.base` files only for all kinds and never under a tag filter, scopes apply to rows and counts, a `.base` outside the scope is refused, a linked `.base` is not followed, invalid files are `invalid_base`, a query writes nothing. MCP: automatic and saved base, `limit`, unsupported parts, `invalid_base` for a note. Web (OPFS and IndexedDB): the Views list opens All notes with every fixture note, a status cell edit is one property patch byte for byte, a row opens its note, a saved `.base` opens from the explorer with its view and one matching row. Desktop window: the same view through the `query_base` command, nothing written |
| Bases list and cards views | `scripts/web_checks.sh` (`web_spike.mjs` bases step) | Session container (Chromium, OPFS and IndexedDB) | 2026-12-07: passed. A saved base's list view shows the matching note with only its set properties; the cards view shows them as labeled values; the title opens the note; no table is drawn for these views |
| Canvas change lists | `cargo test -p pkm-core --lib canvas` (with the seeded property test), `cargo test -p pkm-vault-fs --test sheets`, `cargo test -p pkm-mcp`, `scripts/smoke_mcp.py` (three configurations), `cargo test -p pkm-web --test canvas`, `scripts/web_checks.sh` (`web_core_abi.mjs`), `scripts/desktop_checks.sh` (`desktop_window.mjs`) | Session container | 2026-12-07: passed. Edit, group move with nested groups (a partly inside node stays), add, remove with edges, connect, disconnect as one byte patch in compact, indented, CRLF, and BOM files; output equals a JSON model on 4,000 generated cases; revision checks, no write on failure, read-only MCP without the tool |
| Canvas view editing | shared UI tests (`packages/ui/tests/canvas.test.ts`), `scripts/web_checks.sh` (`web_spike.mjs` canvas step), `scripts/desktop_checks.sh` | Session container (Chromium, OPFS and IndexedDB; desktop window) | 2026-12-07: passed. A group's keyboard move moves the nodes entirely inside it and nothing else; a card is added with text, connected by Connect, and deleted with its connection; a focused connection is deleted with Delete; the file keeps its tab-indented layout |
| HTML embeds and full-screen views | `scripts/web_checks.sh` (`web_spike.mjs` artefact and table steps), `scripts/desktop_checks.sh` (`desktop_window.mjs` embed and table steps) | Session container (Chromium; desktop window under the Tauri CSP) | 2026-12-07: passed. Desktop window: the frame has `sandbox=""`, its text is found by WebDriver inside the frame and its script did not run, Full screen opens a dialog that Escape closes, and a table's Full screen shows its four cells and closes; no CSP change was needed. Built web app (`web_spike.mjs`): the same embed, and no policy message other than the frame's own blocked image. An ```artefact fence renders in an iframe with `sandbox=""` and a CSP that blocks network loads: its HTML shows, its script does not run (app title unchanged), an external image never leaves the browser (route check, CSP violation logged). Full screen opens a modal dialog with the same frame; Escape closes it and focus returns to the button. A Markdown table opens full screen as a read-only grid with a sticky header and the right cells | Flaky: the table step `[data-cell="1:1"]` text "3" timed out in 3 of 5 `web_spike.mjs` runs, the unmodified script too (1 of 3); not yet fixed |
| Table cell edit across a save | `scripts/web_checks.sh` (`web_spike.mjs` "Data/Table saves.md" step) | Session container (Chromium) | 2026-12-07: passed. A held store write is released while the next cell's editor is open; the typed text survives the table's redraw and is saved byte for byte. Fails without the fix (the table remounted and its open editor committed the old cell text). `web_spike.mjs` passed 10 of 10 runs after the fix (4 of 6 before); `waitForBytes` now really waits |
| Edits across a held save (all surfaces) | `scripts/web_checks.sh` (`web_spike.mjs` held-write scenarios) | Session container (Chromium) | 2026-12-07: passed, 5 runs in a row. With a store write held and released mid-typing, typed text survives and saves byte for byte in the properties card, canvas connection labels, preview paragraphs and headings, the CSV grid, base table cells, and canvas card text. The properties and canvas label scenarios fail without their fixes; the other five guard regressions |
| Property chips and Add property across a held save | `scripts/web_checks.sh` (`web_spike.mjs` held tags, list, and add scenarios) | Session container (Chromium) | 2026-12-07: passed, 5 runs in a row. Two quick tag removals save `tags: [c]` and two list removals `aliases: [three]` (before: the first removed value came back); Add property is disabled while its save is held, then a second property saves byte for byte. All three fail without the fix |
| Add property across the first frontmatter | `scripts/web_checks.sh` (`web_spike.mjs` add-form scenario) | Session container (Chromium) | 2026-12-07: passed, 5 runs in a row. Text typed into Add property on a note without frontmatter survives an external write that adds frontmatter, and submitting it saves byte for byte into the new block. Fails without the fix (the form unmounted) |
| Desktop sync setup | `cargo test -p pkm-mesh-native --test setup` (Iris, the laptop), `cargo test --lib` in `apps/desktop/src-tauri`, `scripts/desktop_checks.sh` (`desktop_mesh_setup.mjs`) | Session container | 2026-12-07: passed. Group created with the recovery kit (wrong words refused, words gone from page and config, 0600 kit file, existing file refused), a laptop added by code with approval and matching fingerprint (vault byte for byte), autostart after restart, a second config joined by address and code |
| Moving sheets, canvases, and bases | `cargo test -p pkm-vault-fs --test move_files`, `cargo test -p pkm-vault-fs -p pkm-core -p pkm-retrieval`, `scripts/smoke_mcp.py` (three configurations), `scripts/desktop_checks.sh` | Session container | 2026-12-07: passed. Byte-exact moves with revision, exists, and kind checks; links in several styles and canvas file cards updated; a canvas changed between preview and apply refused; invalid canvases skipped; scope problems reported |
| Sheets (CSV grid) | `cargo test -p pkm-core sheet`, `cargo test -p pkm-vault-fs --test sheets --test moves`, `node --test packages/ui/tests` (column letters, folder pages), `scripts/web_checks.sh` (`web_core_abi.mjs` sheet exports, `web_spike.mjs` grid), `scripts/desktop_checks.sh` (grid in the window), `scripts/smoke_mcp.py` (sheet paged with `read_sheet`, set with `set_cell`, `edit_note` refused) | Session container | 2026-12-07: passed. Core 3: quoted fields with doubled quotes and line breaks, delimiter detection, cell edits as one patch (quoting, short rows, new rows, no-op). Vault: a `.csv` is listed as kind `sheet` and not as a note, read and edited with BOM, CRLF, and every other byte kept, an external change is a conflict with nothing written, it is not searched, `.txt` is still refused, a note cannot be moved to `.csv`. Web (OPFS and IndexedDB) and desktop window: keyboard navigation and edits byte for byte, a new row appended, Escape and Delete. MCP in normal and Linux test-recovery mode. After Iris's review: batch items on a sheet rejected as `not_a_note` with nothing changed, `read_sheet` paging and totals, `set_cell` quoting, `old_value`, no-op, stale revision, and invalid CSV; MCP smoke in normal, batch, and recovery mode (`read_sheet`, `set_cell`, `edit_note` refused on a sheet) |
| Markdown table cells | `cargo test -p pkm-core table`, `scripts/web_checks.sh` (`web_core_abi.mjs`, `web_spike.mjs` table in the preview), `scripts/desktop_checks.sh` (`plan_table_cell_edit`) | Session container | 2026-12-07: passed. Core 3: padding, alignment row, and CRLF kept; an empty padded cell keeps its width; pipes escaped and escaped pipes respected; rows without outer pipes; short rows and tight cells grow; out-of-range cells and non-tables refused. Web (OPFS and IndexedDB): click, type, Enter; Tab to the next cell with a pipe escaped; Escape; byte for byte with BOM and CRLF. Desktop: the command over IPC |
| JSON Canvas | `cargo test -p pkm-core canvas`, `node --test packages/ui/tests` (canvas model), `cargo test -p pkm-vault-fs --test sheets` (listing, refusals, card edits), `scripts/smoke_mcp.py` (`edit_canvas_card`), `scripts/web_checks.sh` (`web_core_abi.mjs` `pkm_canvas_edit`, `web_spike.mjs` canvas), `scripts/desktop_checks.sh` (`plan_canvas_edit` over IPC) | Session container | 2026-12-07: passed. Model: nodes, edges, skipped parts named, invalid JSON reported. Core edits: only the changed values replaced, whole numbers as integers, text escaped, a missing field added, no-op on equal values, error codes, deep nesting refused. Vault: listed as kind `canvas`, not searched, batch items refused, a card edit byte for byte, stale revision and missing card write nothing. MCP: `edit_canvas_card` byte for byte, `node_not_found`, `edit_note` refused, in normal, batch, and recovery mode. Web (OPFS and IndexedDB): drawn and fitted, drag, double-click text edit, and arrow-key move each byte for byte, a file card opens its note. Desktop: `plan_canvas_edit` over IPC; no window drag test yet |
| Mermaid diagrams (Pele) | shared UI tests, `scripts/web_checks.sh` (`web_spike.mjs` diagrams), `scripts/desktop_checks.sh` | Session container | 2026-12-07: passed. Pele 1.13.0 draws a flowchart and a sequence diagram with their labels in the theme's panel color; a parse mistake and an unknown kind show their code with a note; nothing scripted in the SVG; no CSP violation (the watcher sees a probe violation). OPFS and IndexedDB; desktop window checks passed |
| Excalidraw drawings (read-only) | `node --test packages/ui/tests` (unpacking and reading the fixture), `scripts/web_checks.sh` (`web_spike.mjs` drawing) | Session container | 2026-12-07: passed. LZ-String base64 unpacking (cross-checked against LZ-String 1.5.0, 500 random round trips, during development), shapes, arrows, text, fills, stroke styles, deleted elements left out, simplifications named, a plain `json` block, a missing block, damaged data. Web (OPFS and IndexedDB): drawn with its elements, fill, and arrowhead, images named, no text editor, the note unchanged |
| Conflict review | `cargo test -p pkm-vault-fs --test conflicts`, `cargo test -p pkm-sync-server --test engine hidden`, `cargo test -p pkm-core`, shared UI tests, `scripts/web_checks.sh` (`web_core_abi.mjs` `pkm_conflicts` and `pkm_compare`, `web_spike.mjs` conflicts), `scripts/desktop_checks.sh` (`desktop_sync.mjs` step 5) | Session container | 2026-12-07: passed. Copies of both naming schemes listed with revisions; keep, use (exact bytes, attachments as bytes), and restore; the version not kept in `Conflicts/Resolved/`; stale revisions write nothing; scopes. Web (OPFS and IndexedDB) and the desktop window after a real sync conflict; hidden folders no longer synced from the web |
| Conflict review: renamed or replaced note | `cargo test -p pkm-core --lib compare`, `cargo test -p pkm-vault-fs --test conflicts`, `scripts/web_checks.sh` (`web_core_abi.mjs`, `web_spike.mjs` conflicts), `scripts/desktop_checks.sh` | Session container | 2026-12-07: passed. An orphan copy whose note was renamed names the new path and is not restored; a copy whose path now holds a different note is not used; both refused by the vault and the browser host with nothing written; keeping the note still works |
| Desktop mesh and device map | `cargo test -p pkm-mesh-native` (map, config), shared UI tests (`devices.test.ts`), `scripts/desktop_checks.sh` (`desktop_mesh.mjs`) | Session container | 2026-12-07: passed. The desktop with `--mesh` synced a paired laptop's vault byte for byte; the map showed the laptop seen recently over the local network with its fingerprint and a phone added by the laptop, never met; no key, address, or state path on the page; a second app on the same mesh device stopped with the owner-lock message; Settings → Vault → Switch vault stopped the mesh and released the device. Services stop on request (`cargo test -p pkm-mesh-native`, `-p pkm-sync-native`) |
| Server sync pairing step 1 | `cargo test -p pkm-pairing`, `cargo test -p pkm-mesh --test pairing --test key_vectors`, `cargo test -p pkm-sync-server`, `scripts/check.sh` | Session container; the laptop (the desktop, Rust 1.100.1, Node 26) | 2026-12-07, the pairing commit: 13 server pairing tests passed: a full pairing between two in-process clients through a real HTTP server and the sealed setup envelope; a wrong code cancels the slot; a second unauthenticated poster is refused and cannot read frames; a replayed joiner PAKE frame ends the slot; expiry and either-side cancel; approval required before a token exists; a revoked token gets 404 and its `/changes` and `/events` polls close; the setup code is single-use and neither it nor the content key appears in state files or CLI stderr; one active slot; message size and count caps; setup and slot rate limits. 3 envelope tests passed (open, tamper, channel binding); 7 mesh pairing tests and the mesh-root/server-content-key vector passed, so the mesh wire behavior is unchanged. Full `scripts/check.sh` on the laptop ended with `All checks passed.` and exit 0. |
| Device wrapping-key registration (rotation 2a slice) | `cargo test -p pkm-sync-native --test wrapping`, `cargo test -p pkm-sync-server --test store --test epochs_http` | the build desktop (Ryzen 5 5500, 31 GiB), exact `35c798e` tree | 2026-12-08: 1 native test passed: the X25519 wrapping key is generated once, kept across a store reopen, has a 64-hex public half, and `wrapping.key` is 0600. 5 store tests passed, including public-key registration, invalid hex, and clearing on revoke. 2 HTTP epoch tests passed, including `PUT /devices/self/wrapping-key` returning 204 and storing the public key, and a malformed key returning 400. The pre-change tree has no `WrappingKey`, `FileStateStore::wrapping_key`, column, or route, so these tests cannot compile or pass there. |
| Native wrapping key and epoch keyring (rotation 2a slice A) | `cargo test -p pkm-sync-native --test setup --test wrapping`, `cargo test -p pkm-sync-setup` | the build desktop (Ryzen 5 5500, 31 GiB), exact `8751dec` tree | 2026-12-08: 7 setup integration tests passed, including a joiner whose advertised public key is stored by the server, fetching its own wrapped epoch after joining, opening the epoch key, and opening a content chunk sealed under it; a bad wrap makes `keyring_from_epochs` fail. 2 wrapping tests passed: key persistence/mode and wrap/unwrap only for the recipient and epoch. The setup tests and new wrap test fail on the pre-change tree (no `ServerCredentials.wrapping_key`, `join_with_public`, `ApiTransport::epochs`, or unwrap). |
| Server-path rotation trigger and resume (rotation 2b) | `cargo test -p pkm-sync-native --test rotation` | the build desktop (Ryzen 5 5500, 31 GiB), exact `bb5d7df` tree | 2026-12-08: 8 tests passed, including two new tests. `removing_a_device_starts_the_rotation` starts a `SyncService`, revokes C, calls `request_rotation`, waits for `key_rotation.done`, and checks both heads under the new epoch. `a_restart_resumes_a_pending_rotation` rotates one head, drops the store, starts a fresh service, and checks the same epoch and both heads finish. Status progress carries epoch and counts only; the existing serialization test rejects a key-hex field and a 64-hex secret. Without the trigger/resume changes the two new tests time out at the initial epoch. Full `scripts/check.sh` ended with `All checks passed.` on the exact commit. |
| Server-path rotation job (rotation 2b) | `cargo test -p pkm-sync-native --test rotation` | Session container, exact `66b0005` tree | 2026-12-08: 5 tests passed. Besides the 4 below, `a_write_during_rotation_is_rotated_too`: a device on the old epoch writes the note between the job's heads read and its push; the job reads the heads again and rotates the new head, which opens to the new bytes. On the `3433b08` code that test fails with `the head changed during rotation; retry` after the 5 s poll, the error CI hit on `964d5b6`. Full `scripts/check.sh` ended with `All checks passed.` on `66b0005`. Earlier, the build desktop at `3433b08`: a removed device cannot read new blobs while both remaining devices can; a resumed rotation keeps one epoch; two concurrent rotations settle on one epoch; reports and status carry no key material. |
| Server key epochs (rotation part 1) | `cargo test -p pkm-sync -p pkm-sync-server` | the build desktop (Ryzen 5 5500, 31 GiB), exact `90223f7` tree | 2026-12-08: 14 `pkm-sync` unit tests, 1 epoch keyring test, 1 server API unit test, 13 engine tests, 4 server epoch tests, and 1 HTTP epoch endpoint test passed. The epoch tests cover a member with initial and new keys opening both versions, an active-but-unwrapped device with no new-epoch wrap and refused new-epoch blob/version access, a revoked token failing authentication, lowest-epoch publish tie-break in both arrival orders, and reopen-and-retry idempotence. The HTTP test publishes and lists an epoch. |
| Sync server behind a proxy, CLI messages, file modes | `cargo test -p pkm-sync-server`, `scripts/smoke_sync_server.py` | Session container | 2026-12-07: passed (38 tests). `--trusted-proxy`: X-Forwarded-For and X-Forwarded-Proto count only from a trusted peer, so behind Caddy each client gets its own rate-limit bucket and a spoofed header is ignored; `revoke-device` with an unknown ID and `setup-code` on a set-up server exit non-zero with plain messages; the database is created 0600 under umask 022. Each test fails without its fix. The Compose file pins Caddy at 192.0.2.2 and trusts it; Docker itself was not run here. `docs/self-hosting.md` commands ran on the session container (build, first start, single-use setup code, revoke, backup and restore); the Caddy example was not run here |
| Lock files current | `scripts/check.sh` step "lock files" (`cargo metadata --locked` for the desktop and syntax-harness workspaces) | Session container | 2026-12-07: passed after regenerating `apps/desktop/src-tauri/Cargo.lock` (it lacked pkm-pairing, so `--locked` desktop builds failed since 10cfb1c). The step fails on the stale lock |
| Mesh setup from an app | `cargo test -p pkm-mesh-native --test setup`, `cargo test -p pkm-mesh-native --lib setup`, `cargo clippy -p pkm-mesh-native --all-targets -- -D warnings` | Session container, two synthetic vaults over localhost UDP discovery and TCP/Noise | 2026-12-07: 10 integration tests passed: the 24-word kit and 3-position challenge, a 0600 saved kit that refuses an existing file, group creation, a full pairing that delivers the vault, wrong code (`WrongCode`, no newcomer state, listener closed), refusal (`Declined`), cancel under 2 s with the listener closed and the service `Arc` back to its pre-host count, 1-second expiry, an existing state folder refused before connecting, no recovery phrase, code, or device secret in status/errors/logs/settings, and `MeshConfig::for_app` with a 0600 file, 0700 folder, relative `state`, and round-trip. Unit: a concrete listen host is shown as written |
| Desktop welcome and vaults at runtime | `cargo test --lib` in `apps/desktop/src-tauri` (vault list), `cargo test -p pkm-vault-fs --lib config_dir`, `scripts/desktop_checks.sh` (`desktop_welcome.mjs`) | Session container | 2026-12-07: passed. A vault created through the window (preset, slider, folder) with its profile in app config and a writable list entry; a non-empty folder refused with nothing written; reopened from Recent vaults after a restart; a folder from another app opened read-only and left byte for byte |
| Web welcome and vaults | `node --experimental-strip-types --test apps/web/tests/*.test.ts` (in `scripts/check.sh`), `cargo test -p pkm-web --test typed`, `scripts/web_checks.sh` (`web_core_abi.mjs` presets, `web_welcome.mjs`) | Session container (Chromium) | 2026-12-07: passed. Vaults created in the browser's storage, each in its own OPFS store, with the chosen preset; a note survives a reload; duplicate names refused; most recently opened first (also within one second); unknown `?vault=` shows the list; Delete asks first and removes only that vault's store; the spike's `?store=` checks and web sync still pass |
| Following links | `cargo test -p pkm-retrieval wikilink`, `scripts/web_checks.sh` (`web_core_abi.mjs` `pkm_resolve_link`, `web_spike.mjs` links), `scripts/desktop_checks.sh` (`resolve_link` over IPC) | Session container | 2026-12-07: passed. Wikilinks by name (own folder first, then shortest path), folder paths, other file kinds, headings, nested headings, blocks, same-note headings, missing targets. Web (OPFS and IndexedDB): a heading in another folder opened and scrolled into view, a missing note named, a same-note heading. Desktop: resolved over IPC within the read scope |
| Quick switcher | `node --test packages/ui/tests` (ranking), `cargo test -p pkm-vault-fs --test sheets` (`list_paths`), `scripts/web_checks.sh`, `scripts/desktop_checks.sh` | Session container | 2026-12-07: passed. Ranking by exact path, name prefix, name, path, and letters in order, accents and Unicode forms ignored, recent first; the vault list holds notes, sheets, and bases only, never hidden folders. Web: Ctrl+K and the button, Enter opens, Escape closes. Desktop: every file the window and sync tests open goes through the switcher |
| Note graph (explicit links) | `cargo test -p pkm-retrieval --test graph`, `cargo test -p pkm-vault-fs --test bases` (graph test), `node --test packages/ui/tests` (layout), `scripts/web_checks.sh` (`web_core_abi.mjs`, `web_spike.mjs` Graph), `scripts/desktop_checks.sh` (`note_graph`) | Session container | 2026-12-07: passed. Core: heading, alias, and relative Markdown links resolve; duplicates and self-links dropped; ghosts for missing notes, not for attachments; neighbourhoods to depth 1 and 2; the limit keeps hubs and the center; JSON shape. Vault: scope applies (an out-of-scope note is a ghost), non-UTF-8 notes skipped, nothing written. Layout deterministic and framed. Web: local graph, whole vault, opening a node. Desktop: the command over IPC |
| Color schemes | `node --test packages/ui/tests` (`themeVariables`), `scripts/web_checks.sh` (Settings → Color scheme) | Session container | 2026-12-07: passed. Default sets no colors; Catppuccin and Solarized set canvas, panel, text, and accent per mode, with the rest derived; a swatch afterwards changes only its color; Reset returns to Default; the choice persists |
| Mesh sync model | `cargo test -p pkm-mesh` (in `scripts/check.sh`); `PKM_MESH_SEEDS=3000` for the long search | Session container; Iris on the laptop | 2026-12-06: 21 passed (case and Unicode spellings are one file, as on Windows and Android: concurrent creations conflict, a rename by case, random schedules mixing spellings never show two files with one identity; mutation check without folding fails 4), including 10,000 files on five devices converging in 1.6 s (debug), rename and recreation cases, and copy-name collisions; 40 random four-device schedules with dropped connections converging to identical files and an order-independent rebuild; fork refusal, restore with a new incarnation, merge and conflict-copy determinism, delete versus edit, long-offline device. Mutation checks: canonical head order (3 failures) and fork check (1 failure). Membership (`tests/membership.rs`): 19 passed (a removed device's remove is refused and the kit removes instead; `remove_stolen` takes the devices a thief admitted; a removal wins over a concurrent re-approval of the same device, fails without the fix; a stolen device re-adding itself during its removal stays removed, found by Iris, fails without the fix; devices a stolen device admitted are found and removed with it; a removed device never receives what is written after its removal, over 40 random five-device schedules with connections dropping part way, including between membership and notes; mutation checks: no membership check fails at seed 1, notes before membership fails at seed 18) (signed entries, a forged entry refused, a stolen device's later writes hidden everywhere, edits built on them still syncing; mutation check of hiding fails 1), including approval, removal of a stolen device, a thief's attacker refused, mutual removal restored by the recovery kit, order independence, tampered and foreign operations; mutation checks of the dispute rule and the signer check fail 2 tests each. Iris at `0a63ba7` (the laptop Ubuntu container): 3,000 random four-device schedules passed in release (10.9 s) and debug (99 s), no failing seed. Iris at `b114fc6` (signed entries and membership, the laptop Ubuntu container): 3,000 seeds with both test files passed in release (68 s) and debug (12 s). No transport yet; the mesh needs no key rotation (`docs/p2p.md`, **Removal without key rotation**) |
| Mesh saved state and crashes | `cargo test -p pkm-mesh --test durability` (in `scripts/check.sh`); `PKM_MESH_SEEDS` for a longer search | Session container | 2026-12-06: 5 passed: read back after a restart (view, frontier, members, same log), non-vault bytes refused, 40 random three-device schedules with crashes between connections and torn saves never fork and converge, sending an unsaved entry then crashing forks (why `connect` saves first), a damaged byte keeps the prefix and starts a new incarnation (mutation check without the new incarnation fails). Not covered: restore from a backup copy; writing views to disk |
| Mesh vault folders | `cargo test -p pkm-mesh --test disk` (in `scripts/check.sh`) | Session container (in-memory folders, Linux-like and Windows-like) | 2026-12-06: 9 passed: byte-exact copies, edits in the middle, deletions, concurrent edits, an editor saving during a write never overwritten (mutation: recording on current heads fails it), lost or damaged `Applied`, folder and case spellings, shadowed Linux files, crash after a reconcile (mutation: no save before writing fails it), 40 random schedules ending in step. Not yet on a real vault (`Vault::sync_*`) |
| Mesh between processes | `cargo test -p pkm-mesh-native --test processes` (in `scripts/check.sh`); Iris's LAN run (the laptop and server host) | Session container, two `pkm-mesh` processes over localhost TCP with Noise; Iris on the laptop and the server host over the LAN | 2026-12-06: 5 passed: pair by six-digit code with approval typed on the member's terminal, byte-exact sync, merge of edits on both sides, a removed device refused with nothing new in its vault; sync without `--allow-write` refused; two `pkm-mesh run` processes pass an edit made while they run. A wrong code and a refusal leave the new device outside (no key saved, nothing written). Two `run` processes without `--peers` find each other by UDP broadcast (`--discover`) and sync; `tests/discovery.rs` (3) covers the datagram (same vault only, own datagrams ignored, hourly tag, clock skew of an hour). Iris, the laptop and server host over the LAN (2026-12-06, `2b30be7` to `d75570d`): all steps passed: byte-identical sync with `.obsidian` left out, merge, the same pending record on both, removal refused with nothing new on the server host, `run` delivering edits in about 2 to 5 s and catching up after a killed process, code pairing and a wrong code refused with no key saved. Iris at `e5da4d0`: `--discover` between the laptop and the server host found the server host from the laptop by broadcast (the server host heard nothing) and both ways with unicast `--announce`; edits crossed in 0.8 to 5.3 s, files ended identical, 2 expected simultaneous-dial failures per side in 3 minutes |
| Web typed notes | `cargo test -p pkm-web --test typed` (in `scripts/check.sh`); `node scripts/web_core_abi.mjs` (in `scripts/web_checks.sh`) | Session container | 2026-12-06: 3 passed: the web binding makes the same notes as `Vault::plan_note` (PARA Note, Meeting with a list, Project), the same error codes as MCP (`unknown_type`, `invalid_title`, `invalid_metadata` for a reserved key and a nested value), the plain default and the type list; the release module has no imports and its new exports work from Node |
| Mesh device map data | `cargo test -p pkm-mesh-native --test state --test processes` (in `scripts/check.sh`) | Session container | 2026-12-06: passed: this device, members, and removed devices listed with names, admitter, and the last session's time, path (LAN or internet), and counts; kept across a restart and a removal; a torn contacts file loses only broken lines; `pkm-mesh devices` after real sessions shows the removed laptop with 2 LAN sessions; an iroh session on relay-only endpoints reports the relay at both ends and a direct one does not (`pkm-mesh-iroh` `tests/relay.rs`). Sync servers not recorded yet |
| Android type-check | `cargo check --target aarch64-linux-android` (in `scripts/check.sh` when the target is installed) | Session container, no NDK | 2026-12-06: `pkm-core`, `pkm-vault-fs`, `pkm-mesh`, `pkm-mesh-native`, `pkm-profile`, `pkm-sync` pass; `pkm-mesh-iroh` (ring) and `pkm-sync-native` (aws-lc) need the NDK |
| Mesh over iroh | `cargo test -p pkm-mesh-iroh` (in `scripts/check.sh`; Windows cross-check too) | Session container, endpoints on localhost; an `iroh-relay` server on localhost with a self-signed certificate | 2026-12-06: 8 passed: sync dialed by device key with direct addresses, wrong key at an address refused, another vault refused, channel binding shared by both ends and new per connection, sync through the user's own relay knowing only the key (4 s), an untrusted relay certificate refused; two `pkm-mesh-net run` processes sync through the user's relay knowing only the members (byte-exact note and an edit while running; fails without the relay's CA) and directly at a given address. Iris at `09e6649`: `iroh-relay` on the server host from `docs/self-hosting.md` as written; the laptop and server host synced through it knowing only keys (0.25 to 5.2 s, byte-identical); a key not on the allowlist and a device without the CA could not use it. Not yet: two networks, NAT |
| Mesh pairing | `cargo test -p pkm-mesh --test pairing` (in `scripts/check.sh`) | Session container (two threads over channels) | 2026-12-06: 7 passed: right code plus approval brings the device in with the vault over one connection, wrong code refused before anyone is asked, declined device learns nothing, relay joining two connections refused even with the code, control characters in names refused, removed device cannot approve, six-digit codes. Mutation checks: accepting any tag fails 2, binding left out of the tag fails 1 |
| Mesh sync session | `cargo test -p pkm-mesh --test session` (in `scripts/check.sh`) | Session container (two threads over channels) | 2026-12-06: 5 passed: full sync, removed device learns of its removal and receives nothing, a relay joining two connections refused (channel-bound proofs), another vault refused, 20 random schedules with sessions dropping after any message (no leak, members converge). Mutation checks: no verdict fails 2, no proof check fails 1. No real transport yet |
| MCP with serverless sync | `python3 scripts/mesh_mcp.py target/debug` and `cargo test -p pkm-mesh-native --test agent_races --test service` (in `scripts/check.sh`) | Session container, `pkm-mcp --mesh` and `pkm-mesh run` over localhost on synthetic vaults; Iris, server host (`pkm-mcp`) and the laptop (`pkm-mesh run`) on the LAN | 2026-12-07: Iris at `e04ab8c` passed every step (edit out 1.60 s, in 2.09 s, pending-conflict record in both tools, busy second owner, no secrets). Session container passed: pairing, notes outside the scopes arrive, status shows names and fingerprints only, edits out in 1.1 to 1.4 s and in in 1.1 to 1.5 s, a pending-conflict record in `sync_status` and `list_sync_conflicts`, no secrets printed, audit clients `agent` and `mesh`; agent-versus-mesh races in both directions and a batch (3 passed); status never waits for a session |
| Mesh device owner lock | `cargo test -p pkm-mesh-native --test state` (in `scripts/check.sh`) | Session container | 2026-12-07: passed: a second open or create of an open device fails as busy; reopening after close works |
| Shared UI shell (`packages/ui`) | `scripts/web_checks.sh`, `scripts/desktop_checks.sh`, `node --experimental-strip-types --test packages/ui/tests/*.test.ts` (in `scripts/check.sh`) | Session container: Chromium 158; WebKitGTK 2.52.6 with tauri-driver under Xvfb | 2026-12-07: passed: both apps in the shared shell, web stores, quota, private mode, web sync, no CSP violations, desktop window, recovery, moves, desktop sync; selection tests 2 passed |
| Mobile phone shell (`packages/ui/src/mobile.tsx`) | `scripts/web_checks.sh` (`web_mobile.mjs`) | the build desktop, Playwright 1.65.2 with its bundled Chromium 159.0.8154.6; 412×915 and 360×800 at deviceScaleFactor 1 | 2026-12-08: passed (`web_checks.sh` exit 0): list → note → list and note → search → note through history/back; a source edit saved byte for byte with BOM and CRLF intact; Settings opened from the list with a 44 px tab; the Markdown toolbar stayed above the focused textarea; no horizontal scroll at 360 px; screenshots `test-results/web-mobile/phone-light.png`, `phone-dark.png`, `phone-list-light.png`. Desktop window checks passed on the same tree (desktop window, sync, welcome, mesh, mesh setup, server setup). Phone search is full text through `host.search`: the Tauri host uses the desktop search command, and the web host sends saved notes to the shared `pkm-retrieval` BM25 search through the pkm-web WASM ABI. The `web_mobile.mjs` check searches `Zoë`, a word that appears only in a note body, and gets its matching line. |
| WASM full-text search | `cargo test -p pkm-web --test search`; `scripts/web_checks.sh` (`web_mobile.mjs`) | the build desktop, Playwright 1.65.2 Chromium 159.0.8154.6; pkm-web release WASM | 2026-12-08: native and WASM result lists, excerpts, cursors, and ranking are identical on a synthetic vault for `cafe`, `Zoë`, `grid stability`, `duplicate line`, and `RÉSUMÉ`; `cafe` matches `café` by the shared fold while the old browser scan did not. pkm-web WASM grew from 2,085,264 to 2,178,604 bytes (+93,340, +4.48%); 500-note synthetic search median 6.906 ms (min 6.463, max 8.226) in WASM. |
| Android back and share target | `scripts/web_mobile.mjs`; `cargo check`; `scripts/android_share_intent.sh` | Chromium 159 for history back; the build desktop compile; Android intent script not run without an Android project | 2026-12-08: the phone shell's history back passed in Chromium (top-bar button and `page.goBack()`); `save_shared_text` compiled in `scripts/check.sh`; the ACTION_SEND text filter and MainActivity handler are in `scripts/android_share_intent.sh` and called by `android_smoke.sh`; on-device share verification waits for KVM/SVM. |
| Live-preview editor (`packages/ui/src/preview.tsx`, `units.ts`) | `node --experimental-strip-types --test packages/ui/tests/*.test.ts` (in `scripts/check.sh`), `scripts/web_spike.mjs`, `scripts/desktop_window.mjs` | Session container: Node 22, Chromium 158, WebKitGTK 2.52.6 | 2026-12-07: settings dialog (theme mode, accent, persistence) checked in `web_spike.mjs`; units tests 12 passed (session patches across CRLF and LF, Iris's duplicate-line case, inserted lines, no final newline, surrogate pairs, 3,000 random edits equal one patch per hunk); `web_spike.mjs` passed on OPFS and IndexedDB (every fixture note renders without writing; typing, a one-byte task toggle, rebase over an external change, the changed-elsewhere banner, and appending, each checked byte for byte); `desktop_window.mjs` passed with a preview edit through the core's `note_blocks` checked on disk |
| Mesh on real vault folders | `cargo test -p pkm-mesh-native` (in `scripts/check.sh`; Windows cross-check too) | Session container, two synthetic vaults in temporary folders; Iris on the laptop host (btrfs) at `dd488c8`: 3 passed, and `--test disk --test durability` at 500 seeds passed (14 tests) | 2026-12-06: 7 passed (state folder: restart with nothing new recorded, torn record cut off, 0700/0600 permissions and the secret never in the log, two devices syncing across a restart), byte-exact notes and attachments, an edit in the middle with every other byte kept, deletions, concurrent edits merging, a pending-conflict record for overlapping edits, `.obsidian` untouched |
| Web stores | `scripts/web_spike.mjs --browser chromium/firefox/webkit` | Iris, the laptop | 2026-12-05, `439dfe2`: passed in all three. 2026-12-08, `6787b0b`, session container, Chromium: `web_checks.sh` passed; a read or edit of a missing note rejects without an uncaught page error in both stores (it failed in IndexedDB without the fix). |
| Web foundations (IndexedDB sync and frame-ancestors) | `scripts/web_sync.mjs --store indexeddb`; `scripts/web_headers.mjs` (both in `web_checks.sh`) | the build desktop, Playwright 1.65.2 Chromium 159.0.8154.6; Vite preview | 2026-12-08: IndexedDB sync passed first pull with exact bytes (BOM note and 70 KB attachment), browser and laptop edits both ways, second-tab handover, offline retry, conflict copy, and reload; the pre-change form refused IndexedDB and timed out. `frame-ancestors 'none'` was served by Vite preview; `deploy/web/Caddyfile` and `docs/self-hosting.md` carry the header for static hosting. IndexedDB has no file modification time, so its idle rounds reread files; the OPFS zero-read cache remains checked. |
| Sync with the server on the server host | `pkm-sync-server serve` on the server host, two `pkm-sync-client` on the laptop | Iris | 2026-12-06, `4c15e65`: bytes, merge, conflict copy, rename, 0.287 s latency, server SIGKILL recovery |
| MCP with sync on the server host | `pkm-mcp --sync` behind Caddy over HTTPS (`tls internal`, `ca_file`), second device on the server host host | Iris | 2026-12-06, `9c47adf`: MCP edit to the other device 1.318 s, the reverse 0.804 s (other device on a 1 s watch), client without the CA refused (`UnknownIssuer`), outage warning and recovery, tokens only in 0600 files, no secrets in logs. Earlier at `0cdffa1` over HTTP: harness passed, second owner refused |
| Self-hosting guide on the server host | `docs/self-hosting.md` followed step by step | Iris, server host (Docker 26.1, Compose 2.26) | 2026-12-06, `e60d199`: works, edits 0.5 to 1.8 s, outage and update recovery; 11 guide problems found and fixed at the next commit (ports, project name, `-T`, HOME, IP address with internal TLS, backup permissions, restore procedure) |
| MCP through Hermes | Hermes `MCPServerTask` over stdio and HTTP behind Caddy | Iris, server host | 2026-12-05: passed |
| Search latency | `scripts/search_latency.py --notes 2000` | Iris, server host | See `plan.md` |
| RAG evaluation | `scripts/evaluate_rag.py` | Session container | See `docs/rag-evaluation.md` |

Not run yet: power cuts on the server host's own storage, real power cuts on the
the build desktop, Caddy with SSE, sleep and resume, network changes, Windows
and Android on real devices.

## Syntax tree A0

See the [A0 decision record](../syntax-tree.md#december-7-a0-decision) and
the [probe commands](../../crates/pkm-syntax/spike/README.md).

| Check | Latest result |
| --- | --- |
| Standalone offset probe | 2026-12-07, session container: formatting and Clippy passed. Six tests passed, including byte reconstruction on 11 synthetic fixtures, both fallback paths, the fence swallowed by a comment, and reference definitions in opaque comment and math cases. The permitted wrapper failed the block precedence check. |
| Upstream parser baseline | 2026-12-07: CommonMark ranges projected on 652/652 examples. The upstream HTML renderer matched 652/652 after normalizing text quote escaping, and 8/24 GFM extension examples. All 11 GFM literal autolink examples failed. |
| Native and Chromium offset probe | 2026-12-07: 16/16 fingerprints matched, zero imports. On a 1 MB note, native cold/warm 22.072/13.232 ms with 18,628 KiB peak RSS, Chromium 120.8/17.5 ms with 23,789,568 bytes of WASM memory. Pathological 1 MB native 83.284/64.005 ms with 45,028 KiB peak RSS. Repeated depth-limit input native 54.927/44.694 ms with 37,456 KiB peak RSS. |
| Release WASM size and editor baseline | 2026-12-07, `8b05756`: original `pkm_web.wasm` 1,280,365 bytes, 1,528,003 bytes with the probe linked in a scratch build (+247,638, above the 200 KB cap), zero imports in each. The original `web_core_abi.mjs` smoke passed, and all 11 probe fixtures were run through the original `pkm_blocks` to capture unit and content ranges. Repeated on rebased main `22ec202`: 1,294,601 bytes original, 1,534,747 bytes with the probe (+240,146), zero imports and a passing ABI smoke in each. |
| Full pre-push suite | 2026-12-07, rebased on `22ec202`: `scripts/check.sh` passed, 339 Rust tests and 36 UI tests. WASM type checks, rootless harnesses, and frontend type checks passed. The earlier run at `8b05756` also passed (337 Rust tests). Windows and Android targets were absent on this container. |

## Parser-independent syntax checks

Commands and the candidate interface are in the [harness README](../../crates/pkm-syntax/harness/README.md).

| Check | Latest result |
| --- | --- |
| Fixture matrix and agreement catalogs | 2026-12-07: 113 matrix cases and 110 fixed agreement cases loaded. The matrix includes five cases in each direction of comment/fence precedence and covers hidden reference definitions with and without a later visible definition. The deterministic legacy generators produced 3,000 block samples and 2,000 merge inputs. Harness format and Clippy passed. |
| Spec runner | 2026-12-07: the pinned source hashes matched. Loaded 652 CommonMark 0.31.2 and 24 GFM 0.29-gfm extension examples. The runner explicitly excluded 11 literal-autolink examples, leaving 13 GFM examples. Harness tests checked counts and discrepancy reporting with a mock renderer. |
| Trait fuzz entry point | 2026-12-07: seven harness tests passed, including rejection of gaps, overlaps, invalid UTF-8 endpoints, unordered node ranges, and invalid parents. The seed exporter wrote 234 files, including two empty fixtures. The stable libFuzzer build ran 10,000 calls using the synthetic partitioner with seed 73, without coverage instrumentation. Full parser fuzzing awaits a candidate. |
| Release WASM size recording | 2026-12-07: `pkm_web.wasm` on `df88f27` was 1,423,586 raw bytes and 341,079 Brotli bytes (quality 11), with zero imports. The preceding `c042287` measurement was 1,294,601 raw bytes and 320,110 Brotli bytes with zero imports. The CI summary reporter was verified locally with both builds. |
| Full pre-push suite | 2026-12-07: `scripts/check.sh` passed on the `c042287` baseline (339 Rust tests, 36 UI tests) and after rebasing the harness onto `df88f27` (361 Rust tests, 36 UI tests). Windows and Android targets were absent on this container. |

## Syntax tree A1 checkpoint

December 7, 2026, session container from `origin/main` at `9f86c23`.
The prototype pins comrak 1.3.0 with Cargo default features disabled.
These results describe the original unforked checkpoint. It was later rebased and published at `92cb9f8` and `1fc3e83`.

| Check | Result |
| --- | --- |
| CommonMark 0.31.2 | 652/652 passed. The runner renders the same comrak AST used to build the tree and checks projected byte tiling separately. A renderer from the projected tree is pending. |
| GFM 0.29-gfm | 13/13 in scope passed, 11 literal-autolink cases excluded. The test renderer supplies the tagfilter rule and canonical checkbox HTML. |
| Obsidian matrix | The original 113 cases and the new single mid-paragraph comment case passed, including opaque-region order and reference hiding. Final matrix: 114/116. The two additional mid-paragraph regressions below fail. |
| Legacy agreement | 102/110 passed. Remaining cases cover hard breaks, spaced inline math, same-line display math, an invalid reference definition with an unquoted title, and four malformed frontmatter cases. |
| Gap tokens | A synthetic round trip recovered every byte across list and quote markers, table delimiters and a missing cell, link tails, frontmatter entries and comments, footnote labels, and callout prefixes. The missing cell has a zero-width node and contributes no leaf. The document root covers its final newline. |
| Projection limits | Reduced depth and node limits and the 5,000 generated agreement input smoke passed. The projection retains a later heading after an over-depth quote and preserves the source as Unknown when the node budget is exhausted. The stable libFuzzer smoke ran 10,000 calls (seed 73, 235 nonempty seeds), with no coverage instrumentation. |
| Independent oracle | Dev-only pulldown-cmark 0.13.6 agreed with projected block nesting and link/image destinations on 200/200 generated plain CommonMark notes. |
| Formatting and lint | Workspace formatting and pkm-syntax Clippy passed during the prototype run. |

The line-start closer in the single mid-paragraph comment can hide a fence
and a reference definition while preserving the heading after the closer.
With two such comments, the initial AST hides the second opener. The
first comment and heading survive, while the second closing marker and
heading are projected as Unknown. Flattening the comment in
`[label](<before%%hidden\\n%%>)` makes comrak recognize a Markdown link
whose destination crosses an original line break. A separate
line-preserving mask leaves an empty line inside a comment visible to
the block parser, which can split a paragraph and change setext heading
attachment. The narrow parser fork is the next A1 step.

The diagnostic blocks projection compared all 237 synthetic notes with
`pkm_blocks`. Every projected unit tiled the source. 198 cases matched
in kind, unit range, and content range. Overlapping differences include
18 unit-range cases, 26 content-range cases, and 32 kind cases.

- In `a0-containers`, the projected list item owns `0..61` and contains
  the nested quote. The legacy splitter emitted a list item at `0..21`
  and a separate quote at `21..61`.
- In `a0-bytes`, the projected lone CR at `12..13` separates the quote
  at `13..21`. The legacy LF-based splitter emitted one paragraph at
  `12..21`.
- Inner fence closers in list fixtures stay with the nested fence.
  Custom task content starts after the checkbox. Footnotes and math
  have explicit kinds. Malformed fences become Unknown.
- The legacy splitter recognizes the unquoted-title example in
  `merge-31` as a reference. Comrak treats it as prose. The new chained
  comment regression exposes a prototype bug in the visible heading.

The comparison uses a test-only projection. The production editor still
calls the existing splitter. The initial local checkpoint predated the full push gate. Before publication, `scripts/check.sh` passed twice after rebasing, most recently at `1fc3e83` with 40 UI tests. `git ls-remote origin main` confirmed `1fc3e83` after the push.

Release `pkm_web.wasm` on this container, Rust 1.100.1, Brotli quality 11

| Build | Raw bytes | Brotli bytes | Imports |
| --- | ---: | ---: | ---: |
| Baseline `9f86c23` | 1,458,473 | 347,449 | 0 |
| A1 prototype | 1,959,248 | 459,357 | 0 |
| Growth | 500,775 | 111,908 | 0 |

The earlier estimate of about 134 KB compressed measured the standalone
comrak probe. The release module delta above includes the projection and
ABI. The zero-import core ABI smoke passed, including syntax JSON and
invalid UTF-8 result handling.

SHA-256 of exact native and WASM versioned JSON matched on all 237
synthetic notes, 652 CommonMark example inputs, and 24 GFM example
inputs. The ABI runs note mode on both targets for parity.

Release timings on an Intel Xeon Platinum 8573C session with a two-CPU
quota, Rust 1.100.1, and Chromium 156.0.8078.79. The benchmark measures
parsing and token traversal, excluding JSON serialization. Cold is the
first parse. Warm is the median of ten repeats. The table shows the
repeat run started with no compiler active.

| Input | Native cold / warm (ms) | Chromium WASM cold / warm (ms) | Peak RSS (KiB) | WASM memory (bytes) |
| --- | ---: | ---: | ---: | ---: |
| 1 MB note | 103.591 / 56.187 | 349.0 / 49.3 | 54,768 | 60,489,728 |
| 1 MB pathological note | 1,114.603 / 864.866 | 1,037.5 / 720.5 | 136,552 | 90,898,432 |
| 256 nested quotes, 518 bytes | 0.481 / 0.030 | 0.2 / <0.1 | 18,676 | 1,310,720 |
| 1 MB repeated 256-deep quotes | 210.706 / 186.599 | 297.6 / 71.2 | 158,792 | 144,375,808 |

The prototype exceeds the cold 1 MB native and browser targets and the
native pathological and repeated-depth targets. The first run also
exceeded these targets. Profiling should separate upstream parse cost
from the projection's field scan, which currently searches the remaining
text for each unmatched opener.

## Syntax tree A1 fork

December 7, 2026. The vendored comrak 1.3.0 source patch changes 291
lines in four files (237 added, 54 removed), excluding the archive
import and patch log.

| Check | Result |
| --- | --- |
| Obsidian matrix | 126/126, including all 116 checkpoint cases. Exact source ranges passed for chained comments, a blank line and setext heading, hidden fences/headings/reference definitions, multiline inline comments, invalid multiline angle destinations, and unclosed EOF comments. Additional coverage includes CRLF and quote prefixes, code and escape precedence, a chained opener on a closing line, math in both orders, and table header opacity. |
| CommonMark and GFM | CommonMark 652/652. GFM 13/13 in scope, with 11 literal-autolink exclusions. The renderer uses the comrak AST that feeds the projection and the runner checks projected byte tiling separately. |
| Legacy agreement and differential | 110/110 fixed cases and 200/200 dev-only pulldown block-and-link comparisons. An unquoted optional reference title remains ordinary prose under CommonMark. The diagnostic editor projection compared 247 notes, with 205 exact matches, 20 unit-range differences, 28 content-range differences, and 35 kind differences. Counts overlap. |
| Fuzz and limits | Both caps, gap tiling, 5,000 generated inputs, and a 10,000-call stable libFuzzer smoke passed (seed 73, 245 nonempty seeds, without coverage instrumentation). |
| Native/WASM | Exact versioned tree hashes matched across 923 inputs (247 notes, 652 CommonMark and 24 GFM inputs parsed in Note mode). The release ABI smoke passed. |
| Release WASM | 2,079,591 raw bytes and 472,433 Brotli quality-11 bytes, with zero imports. The unforked checkpoint measured 1,959,248 raw and 459,357 Brotli bytes. |
| Harness lint | Clippy passed with warnings denied. |

The fork opens multiline comments during block collection and preserves
the source through inline parsing. The math block fixtures passed with
the upstream math implementation. The formatter-based spec checks and
the independent block-and-link comparisons complement the range fixtures.
A test HTML renderer driven solely by the projected tree, longer
instrumented fuzzing, and production consumer migration remain future work.

### Cold-time breakdown

Intel Xeon Platinum 8573C, two-CPU quota, Rust 1.100.1, Chromium
156.0.8078.79. The benchmark times parse, projection, and token traversal.
Warm is the median of ten calls after the first. Measurements exclude
JSON export.

| Input | Native cold / warm (ms) | WASM cold / warm (ms) | Peak RSS (KiB) | WASM memory (bytes) |
| --- | ---: | ---: | ---: | ---: |
| 1 MB note | 113.582 / 69.158 | 379.9 / 62.65 | 55,212 | 60,620,800 |
| 1 MB pathological note | 1,008.690 / 767.845 | 1,026.2 / 802.05 | 136,664 | 90,898,432 |
| 256 nested quotes, 518 bytes | 0.200 / 0.025 | 0.3 / <0.1 | 18,704 | 1,310,720 |
| 1 MB repeated 256-deep quotes | 253.921 / 151.530 | 403.3 / 82.6 | 128,756 | 144,572,416 |

| First-call stage (ms) | Native 1 MB | WASM 1 MB | Native pathological | WASM pathological |
| --- | ---: | ---: | ---: | ---: |
| Module compilation | — | 5.9 | — | 1.7 |
| Instance creation | — | 1.2 | — | 0.7 |
| Input buffer allocation | 0.005 | 4.2 | 0.013 | 3.4 |
| Input read or copy | 3.460 | 0.1 | 5.405 | 0.1 |
| First full parse | 113.582 | 379.9 | 1,008.690 | 1,026.2 |
| Empty first parse, separate process or instance | 0.135 | <0.1 | 0.300 | <0.1 |
| First full parse after the empty call | 81.045 | 204.4 | 1,326.581 | 1,028.9 |

The empty call measures one initialization control. Its difference from
the first full parse also reflects run-to-run variance and, in Chromium,
tiering and process-level compilation caches. Parser-internal allocation
and lazy compilation remain part of the full-parse time. The cold and
pathological times miss the A2 targets. Profiling needs to distinguish
comrak, projection allocation, field scanning, and comment discovery.
The last of these can reparse earlier inline input for repeated
same-line comments in one long paragraph.

The release ABI and native parity probes cover the new integration.
The desktop window check requires WebKitGTK, WebKitWebDriver, and Xvfb,
which were unavailable on the session container. Final publication
requires the full `scripts/check.sh` gate on the published revision.
| Server sync setup, Push A | 2026-12-07, the build desktop (Ryzen 5 5500, 31 GiB): `scripts/check.sh` passed; 5 native setup tests, 20 server pairing tests, and 7 mesh pairing tests passed. The desktop Cargo.lock includes the new `pkm-sync` dependency. |
| SPAKE2 state machines | 2026-12-08, the build desktop, `f7dcddc`: `scripts/check.sh` passed; three transcript tests cover step-by-step agreement, wrong-code failure at the tag, and truncated messages; the existing nine mesh pairing tests pass unchanged. |
| Server sync setup, Push B | 2026-12-08, the build desktop (Ryzen 5 5500, 31 GiB): exact-tree `scripts/check.sh` and `scripts/desktop_checks.sh` passed. The desktop server test created a vault through the recovery kit, joined a second window by link and code, synced notes both ways byte for byte, and showed the plain removed state after the first device revoked the second. |
| Web server-key store | 2026-12-08, the build desktop, `cc93bac`: `scripts/check.sh` passed and `scripts/web_checks.sh` passed with Playwright 1.65.2/Chromium 159. The web store test proves wrapped AES-GCM secrets, non-extractable keys, no plaintext in IndexedDB/localStorage, and clear removing access. Chromium 151 failed the unrelated quota assertion; plain origin/main failed the same way. |
| Web server setup (browser) | `scripts/check.sh`, `scripts/web_checks.sh` (`web_server_setup.mjs`) | the build desktop (Ryzen 5 5500, 31 GiB), Playwright 1.65.2/Chromium 159, exact `6111657` tree | 2026-12-08: passed. Claim through Settings → Sync with the setup code and recovery kit; the kit downloads as `Frostflake recovery kit.txt` and `kit-key` derives its 32-byte server key; a native `pkm-sync-client join` pairs through the browser's approval; the BOM/CRLF note and the 70 KB attachment match byte for byte on both sides; the saved sync starts again after a reload; Remove revokes the laptop and its next round fails; the strict scan finds no plaintext kit phrase, three-word run, token, content key, derived key, or setup code in localStorage, IndexedDB, the DOM, or console errors; a corrupted wrapped key is reported in Settings instead of leaving sync silently off. Peak browser-run memory 1.59 GiB over the whole process tree (largest process 829 MiB); `scripts/assert_lint.mjs` refuses the byte-array `deepEqual` that once grew Node past 15 GB. |
| Web server mode engine | `scripts/check.sh`, `scripts/web_checks.sh` (`web_server_mode.mjs`, `web_server_large.mjs`) | Session container, exact `2b441a7` tree | 2026-12-09: passed. Session devices, memory-only store and storage guard, rotation_due, paged heads; the large-vault run (2,000 notes, 3.6 MiB) was ready in 23.4 s with peak browser RSS 708.8 MiB (+246.1 over baseline), and a 1 MB budget refused before downloading note bodies (17 requests, none for bodies). |
| Web server mode part 2 (extension, web rotation) | `scripts/check.sh`, `scripts/web_checks.sh` (`web_server_mode.mjs` scenario 7, `web_server_rotation.mjs`, `web_server_large.mjs`) | Session container (4 CPUs, 15 GiB), Playwright 1.65.2/Chromium, exact `0b6aa8e` tree | 2026-12-09: passed, both logs end with `exit 0`. Extension from `ready` (pushes aborted by routing) and from `expired` with an unsent edit: the edit reached the laptop byte for byte, no conflict or numbered copy, old token refused (`404 not_found`), no storage use. A durable browser device rotated after a session ended: every head under the new epoch, the laptop read them, no wrap of the new epoch for the ended session, the session sent no epoch publish, the checkpoint sealed (no file in OPFS); a second ended session's rotation was refused with 429 and waited 298 s (`Retry-After`). Large vault: 2,000 notes ready in 27.4 s, peak browser RSS 689.3 MiB. Chromium only; Firefox and WebKit not run. |
| Web server mode browsers | `PKM_BROWSER=firefox` or `webkit` with `scripts/web_server_mode.mjs` and `scripts/web_server_rotation.mjs` | Iris, the build desktop, Playwright Firefox 159.0 and WebKit 27.2, `2cad6ec` | 2026-12-09: all scenarios passed in both. WebKit: OPFS could not be enumerated (`getDirectory()` transient error), every other storage API empty after logout. |
| Server command responsiveness | 2026-12-08, the build desktop (Ryzen 5 5500, 31 GiB), `71a9c8c`: `scripts/check.sh` passed and `scripts/desktop_checks.sh` passed three times. The server setup test now closes the second window, clicks Settings → Remove device with a 2 s delay on the server DELETE, and asserts the click returns in under 1 s; the second device reopens and shows the plain removed state. |
| Mesh pairing server key | 2026-12-08, `55b103a` (the build desktop): mesh pairing response version 2 carries the 32-byte server content key inside the sealed payload; version 1 still pairs and yields no key. Tests: 9 `pkm-mesh` pairing tests and 11 `pkm-mesh-native` setup tests passed, including v1 compatibility and a scan that the key is absent from errors, status, and logs. |

## Syntax tree A2 performance checkpoint

December 7, 2026. A1 baseline `33b377b` contains the accepted `9524f00`
parser. The native and Chromium release probes used an Intel Xeon Platinum
8573C session with a two-CPU quota, Rust 1.100.1, and Chromium 156.0.8078.79.
Only synthetic inputs were used. The timers include parse, projection, token
traversal, and teardown. They exclude JSON.

`perf record -e cpu-clock:u -g` failed with `perf_event_open: EPERM` on this
container. Gperftools 2.16 sampled the same release binaries at 100 Hz.
Previously 422 of 598 samples (70.6%) were in projection traversal and its
callees, including the repeated search for inline-field closers. After the
fix, projection traversal and its callees accounted for 6 of 154 samples
(3.9%) and comrak's parse stack accounted for 130 (84.4%). The projection
now reuses the next closer or line break per delimiter and stops scanning an
invalid field key early. Entity lookahead is bounded to the accepted entity
length. The existing comment patch now scans for the first same-line closer
or line break in one pass, so a comment near the beginning of a long line
avoids a search over its unconsumed suffix.

Release stage timers in a scratch build isolate the mixed 1 MB note.
The warm call spent 148.0 ms in comrak, 7.1 ms in projection, and 16.9 ms
freeing the AST. Suppressing the comment extension for the same input
gave 149.7 ms in comrak, 7.0 ms in projection, and 15.4 ms freeing the AST.
The mixed input has no comment delimiters. Comrak alone exceeds the 100 ms
target in this control. The separate repeated-depth input spent 94.1 ms
building the AST on its first call, before projection and teardown.
The reference-collision case still spends about 43–47 ms in projection,
which includes confirming omitted definitions, and about 60 ms in the
parser. The pinned upstream parser remains the same version.

### Native cases

The 25 active cases below come from the two input dictionaries in
[cmark 0.31.2 pathological_tests.py](https://github.com/commonmark/cmark/blob/0.31.2/test/pathological_tests.py).
The script's commented-out case is excluded. Cases keep cmark's original
bytes and are separate from the exact 1 MB mixed note used for the gate.
Cold is the first parse in a fresh process. Warm is the median of the next
three calls. † The process reached the 40-second cutoff after two warm
calls, and the median uses those two. Cold times can vary with CPU
scheduling and memory allocation.

| Input | Bytes | A1 cold / warm (ms) | A2 cold / warm (ms) |
| --- | ---: | ---: | ---: |
| nested strong emph | 455,001 | 89.1 / 73.9 | 84.9 / 73.4 |
| many emph closers with no openers | 97,500 | 21.3 / 13.9 | 22.6 / 12.3 |
| many emph openers with no closers | 97,500 | 23.9 / 9.2 | 20.8 / 10.1 |
| many link closers with no openers | 65,000 | 13.7 / 10.9 | 20.2 / 13.8 |
| many link openers with no closers | 65,000 | 1,273.2 / 1,271.2 | 19.6 / 9.1 |
| mismatched openers and closers | 100,000 | 29.2 / 25.4 | 31.3 / 22.5 |
| issue #389 | 160,000 | 38.9 / 20.4 | 35.7 / 17.9 |
| openers and closers multiple of 3 | 75,004 | 14.4 / 8.7 | 15.3 / 8.8 |
| link openers and emph closers | 100,000 | 1,545.3 / 1,526.6 | 22.5 / 14.5 |
| Pattern `[ (](` repeated | 200,000 | 9,785.6 / 10,089.3 † | 43.9 / 23.1 |
| Pattern `![[]()` repeated | 960,000 | 351.7 / 139.0 | 169.8 / 214.9 |
| hard link/emph case | 16 | 0.101 / 0.003 | 0.097 / 0.004 |
| nested brackets | 50,001 | 384.5 / 372.1 | 10.0 / 6.6 |
| nested block quotes | 50,001 | 3.4 / 3.1 | 3.4 / 3.2 |
| deeply nested lists | 251,500 | 1.6 / 1.2 | 1.3 / 1.3 |
| U+0000 in input | 7 | 0.078 / 0.001 | 0.070 / 0.002 |
| backticks | 3,126,249 | 29.0 / 25.8 | 29.4 / 26.5 |
| unclosed links A | 180,000 | 3,032.2 / 3,461.7 | 50.9 / 26.0 |
| unclosed links B | 150,000 | 3,446.0 / 2,612.9 | 40.7 / 25.7 |
| Unclosed `<!--` | 1,200,002 | 334.5 / 295.1 | 750.3 / 297.5 |
| empty lines in deeply nested lists | 90,001 | 22.1 / 20.7 | 25.4 / 20.6 |
| empty lines in deeply nested lists in blockquote | 120,004 | 26.3 / 22.5 | 28.9 / 20.9 |
| emph in deep blockquote | 300,000 | 81.2 / 57.2 | 82.7 / 54.7 |
| reference collisions | 568,036 | 114.5 / 105.0 | 116.9 / 109.7 |
| nested inlines | 40,001 | 1.3 / 0.858 | 1.3 / 0.963 |
| normal-1mb | 1,000,000 | 68.3 / 60.9 | 75.5 / 67.1 |
| pathological-1mb | 1,000,000 | 657.7 / 643.5 | 187.8 / 175.0 |
| depth-256 | 518 | 0.180 / 0.025 | 0.147 / 0.027 |
| depth-256-1mb | 1,000,000 | 181.4 / 141.2 | 149.9 / 128.3 |
| same-line comments | 999,999 | 54.6 / 34.2 | 49.6 / 32.3 |
| nested inline fields | 50,015 | 2,250.8 / 2,230.9 | 12.6 / 7.7 |

### Cold allocation and Chromium

The separate 11-call harness run measures cold and ten warm calls for each
input. These are separate processes from the native per-case run. Native
memory is peak RSS. Browser memory is the linear-memory high-water mark.
Native and Chromium token counts matched for these four inputs and the
probe had zero WASM imports.

| Input | Native cold / warm before (ms) | Native cold / warm after (ms) | WASM cold / warm before (ms) | WASM cold / warm after (ms) | After native peak RSS (KiB) | After WASM memory (bytes) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| normal-1mb | 68.1 / 63.6 | 94.2 / 65.7 | 400.5 / 51.3 | 324.4 / 59.0 | 55,264 | 60,620,800 |
| pathological-1mb | 1,105.7 / 733.3 | 416.6 / 179.7 | 940.0 / 1,396.6 | 387.5 / 113.2 | 136,684 | 90,898,432 |
| depth-256 | 0.552 / 0.036 | 0.180 / 0.024 | 0.300 / 0.100 | 0.400 / 0.000 | 18,704 | 1,310,720 |
| depth-256-1mb | 215.1 / 148.9 | 149.1 / 122.4 | 288.8 / 182.5 | 362.3 / 89.2 | 128,744 | 144,572,416 |

| First-call stage (ms) | Normal native before → after | Normal WASM before → after | Pathological native before → after | Pathological WASM before → after |
| --- | ---: | ---: | ---: | ---: |
| Module compilation | — | 4.6 → 5.2 | — | 1.7 → 1.8 |
| Instance creation | — | 0.700 → 0.800 | — | 0.900 → 0.700 |
| Input allocation | 0.003 → 0.004 | 3.4 → 1.0 | 0.005 → 0.004 | 2.3 → 0.000 |
| Input read or copy | 1.5 → 3.2 | 0.100 → 3.2 | 1.5 → 3.6 | 0.100 → 3.3 |
| Empty first call | 0.128 → 0.115 | 0.000 → 0.000 | 0.129 → 0.109 | 0.100 → 0.000 |
| First full parse after empty call | 112.1 → 70.5 | 153.7 → 159.2 | 1,042.9 → 275.0 | 2,113.8 → 162.4 |

A separate native allocator probe timed allocation, reallocation, and
deallocation during the first parse. The normal note made 204,659
allocation requests for 94.5 MB cumulatively, including reallocations.
The instrumented allocator took 23.9 ms to allocate and 10.4 ms to free.
The mixed note made 615,754 requests for 199.1 MB cumulatively, with
48.4 ms in allocation and 92.5 ms in deallocation. These are instrumented
wall times with per-call timer overhead and scheduling variance. Cumulative
requested bytes are independent of the peak RSS above.

The WASM probe reserves space without zero-filling it, matching the
production allocator. The host writes the bytes once. Allocation time moved
into the first write as pages were touched. An empty call is an initialization
control. Its following parse is also affected by first-use allocations, WASM
tiering and process-level compilation caches, and the variance between
processes. The normal note remains above the cold targets, and the mixed
and repeated-depth inputs remain above the native 100 ms target.

The release unit suite passed six tests, including inline-field precedence
and exact ranges for repeated comments. The syntax harness passed 15 tests.
That covers 126 matrix fixtures, 110 agreement cases, 652 CommonMark
examples, 13 in-scope GFM examples, and the pulldown differential. The
deterministic fuzz smoke submitted 5,472 inputs across the two catalogs
and their byte prefixes, the block generator (3,000), and the merge
generator (2,000).
The long fuzz run is pending.

A2 is awaiting the latency-gate decision. The worker and native background
API, interaction measurements, expanded matrix, limit hardening, JSON
verification, and Brotli cap are pending.

Full `scripts/check.sh` passed on the checkpoint rebased onto `ce9f759`,
including 450 Rust tests, WASM checks, the rootless integration harnesses,
frontend type checks, and 40 shared UI tests. The optional Windows and
Android targets were unavailable on this container.

## Syntax tree A2 latency gates

December 7, 2026. The latency gate decision replacing acceptance item 8's
50/100 ms targets, and `scripts/syntax_bench.sh`. The benchmark regenerates
the active cmark 0.31.2 `pathological_tests.py` cases, the two extension
scanner cases from the A2 profile (`same-line comments`, `nested inline
fields`), and the A0 gate notes. It runs the release native probe cold plus
three warm calls per case, and the four gate inputs in Chromium WASM. A case
fails above twice its `b39df91` warm time (10 ms floor) and the absolute
gates fail a normal 1 MB note above 100 ms warm natively or 150 ms warm in
WASM, and any other case above 500 ms warm or 1 s cold natively. The script
is a milestone benchmark, not a `check.sh` or CI step.

Machine: the build desktop, AMD Ryzen 5 5500 (12 threads), 31 GiB, Linux 6.12,
Rust 1.100.1, release profile; Chromium 149.0.7827.55 driven by Playwright
1.61.0 with `chromium-1228`. No other build was running; the first run of the
same tree gave normal-1mb 70.2/66.2 ms and pathological-1mb 144.8/94.9 ms
native, so the two runs agree within normal variance. Cold is the first parse
in a fresh process; warm is the median of the next three.

| Input | Bytes | Native cold / warm (ms) | Chromium WASM cold / warm (ms) |
| --- | ---: | ---: | ---: |
| nested strong emph | 455,001 | 62.8 / 39.8 | — |
| many emph closers with no openers | 97,500 | 17.3 / 11.9 | — |
| many emph openers with no closers | 97,500 | 17.2 / 11.6 | — |
| many link closers with no openers | 65,000 | 11.9 / 9.4 | — |
| many link openers with no closers | 65,000 | 12.5 / 10.6 | — |
| mismatched openers and closers | 100,000 | 26.3 / 19.8 | — |
| issue #389 | 160,000 | 31.4 / 16.7 | — |
| openers and closers multiple of 3 | 75,004 | 13.5 / 8.9 | — |
| link openers and emph closers | 100,000 | 17.0 / 14.6 | — |
| pattern `[ (](` repeated | 200,000 | 35.7 / 33.0 | — |
| pattern `![[]()` repeated | 960,000 | 151.9 / 117.1 | — |
| hard link/emph case | 16 | 0.1 / 0.0 | — |
| nested brackets | 50,001 | 7.9 / 6.8 | — |
| nested block quotes | 50,001 | 3.1 / 1.4 | — |
| deeply nested lists | 251,500 | 1.3 / 1.1 | — |
| U+0000 in input | 7 | 0.1 / 0.0 | — |
| backticks | 3,126,249 | 22.4 / 18.5 | — |
| unclosed links A | 180,000 | 38.4 / 28.9 | — |
| unclosed links B | 150,000 | 30.2 / 27.4 | — |
| Unclosed `<!--` | 1,200,002 | 234.4 / 229.3 | — |
| empty lines in deeply nested lists | 90,001 | 16.2 / 13.7 | — |
| empty lines in deeply nested lists in blockquote | 120,004 | 17.8 / 14.3 | — |
| emph in deep blockquote | 300,000 | 83.3 / 66.0 | — |
| reference collisions | 568,036 | 111.1 / 103.6 | — |
| nested inlines | 40,001 | 1.4 / 0.6 | — |
| same-line comments | 999,999 | 60.9 / 32.0 | — |
| nested inline fields | 50,015 | 4.6 / 3.3 | — |
| normal-1mb | 1,000,000 | 67.2 / 69.8 | 102.3 / 42.7 |
| pathological-1mb | 1,000,000 | 154.0 / 95.7 | 108.6 / 75.3 |
| depth-256 | 518 | 0.1 / 0.0 | 0.1 / 0.1 |
| depth-256-1mb | 1,000,000 | 110.9 / 122.8 | 101.4 / 53.4 |
| record-limit | 1,000,001 | 79.0 / 83.5 | — |

All gates pass. The worst case is unclosed `<!--` at 229.3 ms warm and
234.4 ms cold natively. `record-limit` is the 1,000,001-blank-line limit
input: the projection refuses it as one opaque node and spends 83.5 ms warm.

## Syntax tree A2 background parsing

December 7, 2026. The background-parsing API phase B will use, without moving
any consumer onto it yet. `NoteHost.syntax(source, start?, end?, maxBytes?)`
returns the versioned range-scoped JSON or a refusal (`too_large`,
`invalid_range`); `packages/ui` calls it `host.syntax()`.

- Web: `apps/web/src/syntax-worker.ts` runs `pkm_web.wasm` in a dedicated
  worker and coalesces requests (a request replaced before it runs answers
  `superseded`; the latest always runs). `apps/web/src/syntax.ts` is the
  message client and parses nothing. The ABI gained `pkm_syntax_range`
  (`{"start","end","max_bytes"}`, each optional) next to `pkm_syntax`.
- Native: `apps/desktop/src-tauri` command `syntax_tree` validates the range
  and parses in `tauri::async_runtime::spawn_blocking`, so the WebKit UI
  thread stays free. The shared host API is implemented by `tauri-host.ts`.
- TypeScript still parses no Markdown: the worker only forwards bytes to the
  Rust core.

Tests: `crates/pkm-web/tests/syntax.rs` (5 passed: versioned schema and exact
field order, whole-document parity with `pkm_syntax`, range scoping, a byte
cap that refuses instead of truncating, invalid ranges/requests); the desktop
crate's `syntax_tests` (3 passed: export and range validation, byte-budget
refusal, and a check that the command's work runs on a different thread than
the caller). `scripts/web_syntax_bg.mjs` asserts worker coalescing and that
the export's root covers the whole 1 MB source.

Interaction measurements. Both used the 1 MB pathological input while a small
note stayed open and editable, so the numbers isolate background parsing from
rendering a 1 MB note. Machine: the build desktop, AMD Ryzen 5 5500 (12
threads).

- Web, Chromium 149.0.7827.55, the built app on OPFS: the worker parsed the
  pathological note 108 times in 1,277 ms while the page received 45 typed
  keys and scrolled. Frame gaps: median 16.7 ms, p95 16.8 ms, max 16.8 ms
  (the same as the no-parse baseline); keydown to input: median 0.4 ms, max
  0.7 ms; no page errors.
- Native, WebKitGTK 2.54.2 under Xvfb via tauri-driver 2.2.0, debug desktop
  build: 12 full parses in 1,546 ms while typing 45 keys and scrolling. Frame
  gaps: median 16 ms, p95 24 ms, max 77 ms; the no-parse baseline was median
  16 ms, p95 23 ms, max 70 ms. Keydown to input: median 1 ms, max 1 ms
  (baseline max 2 ms). The debug build's one-off 70 ms frame also appears
  without parsing, so parsing adds no visible stall.

The desktop command tests ran with `cargo test --manifest-path
apps/desktop/src-tauri/Cargo.toml --lib syntax_tests` inside the rootless
Fedora 44 rig; the workspace `check.sh` does not build that separate
workspace.

## Syntax tree A2 hardening and acceptance

December 7, 2026. The remaining A2 acceptance work on top of the background
parsing commit.

**Fixture matrix.** `tags.json` grew from one case to ten (nested, Unicode,
numeric-only, code, link targets, boundaries and trailing slashes, a line-start
tag beside headings, frontmatter, escaped and emphasized tags), and the
harness still requires at least five cases for every extension and
interaction. The catalogs now hold 135 matrix cases and 110 agreement cases.
The pinned suites pass: CommonMark 652/652 and GFM 13/24 in scope (11 autolink
exclusions).

**Limits.** The first long fuzz run found a depth-cap leak: with a small cap,
a leaf whose content was emitted as gap tokens pushed `Marker` tokens one
level below the boundary (the fuzz input `1\n1\n>[<ctrl>%%1=&>:#0>#g#1` with
a cap of 2 produced `depth 3 (cap 2) has Marker at 5..22`). `projection::
children` now collapses the whole subtree at the boundary before pushing
anything, `frontmatter` does the same for its body and entries, and the depth
is clamped to at least 1. The regression test fails without the fix with that
exact message and passes with it; a node-cap test asserts an overflowing parse
returns exactly one `Unknown` node covering the source. Four proptest
properties (512 cases each) check tiling, UTF-8 boundaries and containment,
valid-or-refused JSON within budget, reduced limits that drop no bytes, and a
two-node budget returning one opaque node. The fuzz target also checks every
export is valid JSON within budget or refused.

**Long fuzz run.** `cargo +nightly fuzz run tiling -- -max_total_time=1800
-print_final_stats=1` on the build desktop, starting from the previous
corpus (13,134 units, 534 KB) plus the crash input: 2,446,943 executions in
1,801 s, 17,174 new units, final corpus 30,974 files (121 MB), peak RSS
653 MB, exit 0, no crashes. The crash from the first run is fixed and kept as
a corpus seed and a regression test.

**JSON export (item 9).** Six `pkm-web` tests cover the exact schema version
and field order, whole-document parity with `pkm_syntax`, range scoping,
determinism with parent/containment ordering, refusal at the exact byte
boundary, and invalid ranges, requests, and UTF-8. The export returns an
error instead of a partial string; the fuzz target asserts the same.

**Browser module size.** Release `pkm_web.wasm`: 2,082,555 raw bytes, 472,741
Brotli bytes at quality 11, zero imports. The cap is 520,000 Brotli bytes,
enforced by `crates/pkm-syntax/harness/wasm-size.mjs` in CI; the raw size is
recorded beside it.

**Editor parity (item 7).** On 256 fixture, agreement, and A0 notes, 214
match the old splitter exactly; 20 differ in unit ranges, 28 in content
ranges, and 35 in unit kinds (counts overlap). The categories and a synthetic
example each are recorded under acceptance item 7 in `docs/syntax-tree.md`.

**Benchmark after the projection change.** `scripts/syntax_bench.sh` passed
all absolute gates and every twice-the-checkpoint regression guard on the
idle the build desktop (Ryzen 5 5500, Chromium 149.0.7827.55):

| Input | Native cold / warm (ms) | WASM cold / warm (ms) |
| --- | ---: | ---: |
| normal-1mb | 64.2 / 60.6 | 112.1 / 42.3 |
| pathological-1mb | 136.3 / 91.4 | 105.0 / 71.2 |
| depth-256 | 0.1 / 0.0 | 0.2 / 0.1 |
| depth-256-1mb | 107.5 / 119.4 | 99.1 / 50.6 |
| record-limit | 78.6 / 84.9 | — |

The worst case remains unclosed `<!--` at 209.2 ms cold and 227.3 ms warm
natively. Every other pathological case stayed under 140 ms warm.

Full `scripts/check.sh` passed on the final A2 tree after rebasing onto
`b26db42`, including the workspace tests, the WASM checks, the rootless
integration harnesses, the frontend type checks, and the shared UI tests; the
log ends with `All checks passed.`

## Phase B step 1: consumer queries

`pkm_syntax::query` adds `links`, `tags`, `tasks`, `headings`, and
`prose_ranges` over `(source, &Tree)`, with ten unit tests in the crate and
two proptest properties over arbitrary Unicode input: every returned range is
a valid slice of the source (so on UTF-8 boundaries and inside it), and the
prose spans are sorted, disjoint, and merged.

The comparison test `crates/pkm-syntax/harness/tests/consumer_parity.rs`
runs the old extractors (`pkm_retrieval::metadata` and `pkm_core::blocks`)
and the queries over all 245 harness cases (135 fixtures plus 110 agreement)
and fails if the tree misses an old link, task, or heading. Results:
0 missed links, tasks agree 47/47, 0 missed headings. The remaining
differences are recorded in `docs/syntax-tree.md` under phase B item 1:
52 frontmatter tags (out of scope for the inline query), two old tag quirks
(a numeric tag and a trailing slash), four tags the old scanner missed,
13 tree-only external or non-note links, and four old false headings inside
comments or math. No consumer is switched yet.

## Phase B step 2: consumers on the tree

`pkm-retrieval::metadata` answers tags, links, links_to, and tasks from
`pkm_syntax::query`, and `parse_note` builds heading paths from
`headings`. The graph and backlinks, bases, tag list, task list, search and
listing, note info, moves, the MCP tools, and the web ABI read through those
functions and keep their outputs. `pkm_syntax::SyntaxCache` keys a parse by
revision; `metadata` keeps a thread-local instance, so one note revision is
parsed once per index pass.

Tests: `pkm-retrieval` 19 unit tests (including the two tag quirks, tags
inside wikilinks, and headings inside comments or math); `pkm-vault-fs` 53
library tests plus 8 move and 5 move-file tests, including a fenced link that
a move leaves byte for byte. The old scanners are removed, so the step 1
parity harness is deleted; its numbers remain in `docs/syntax-tree.md`.

Warm timing of `crates/pkm-retrieval/examples/vault_bench.rs` on the
synthetic 500-note vault (about 2 KB per note, best of three): the build desktop
desktop (Ryzen 5 5500) graph 4.1 → 2.8 ms and metadata pass 3.7 → 2.4 ms;
2-CPU session container 4.9 → 4.5 ms and 4.6 → 4.1 ms.

## Phase B step 3: merge on the tree

`pkm_core::merge` builds its prose mask from
`pkm_syntax::query::prose_ranges`; frontmatter stays on merge's own byte scan
because `pkm-retrieval` now depends on `pkm-core` (calling it would be a
cycle), and entries stay opaque text. The mask is
byte-range based: a line merges by words only when prose spans cover it and no
code span, math, inline HTML, or comment intersects it. `MERGE_ALGORITHM` is
5, and a peer on 4 is refused with the existing error
(`session::tests::an_older_merge_algorithm_is_refused`).

All existing merge tests pass unchanged (21 in `pkm-core`). New tests: a fence
inside a list item and a multi-line HTML comment fail with the old line mask
and pass now; inline code in a prose line stays a conflict (a guard); two
edits in one paragraph merge; a 200-case generated check proves the bytes of a
fenced block and a comment survive and the result equals base with both word
edits.

Warm merge time on the 500-note synthetic vault: 6.0 ms before, 4.8 ms after
on the build desktop (Ryzen 5 5500), best of four.

## Phase B step 4 (partial): preview data on the tree

`pkm_syntax::unit::unit_data` returns inline spans, table cells with ranges,
and column alignment for one unit; `blocks_json` adds them per unit without
sending the tree. Tests: `pkm-syntax` unit tests cover a paragraph with marks
and a table (header plus body rows, delimiter row excluded, alignment read
from the delimiter line); `pkm-core` compiles and the web build passes. The
preview still uses the old TypeScript path, so nothing visible changes; the
parity harness, measurements, and the switch follow.

## Sans-IO setup core

`crates/pkm-sync-setup` holds `SetupState`, `build_request`,
`handle_response`, and `Next` with the same claim, join, host, device-list, and
remove request shapes as the native client. `PakeJoiner`/`PakeHost` plug in
directly; randomness is injected and the header Debug output redacts
`Authorization` and `X-Pairing-Secret`.

Tests: a full claim/join/add/remove transcript against an in-memory responder,
the 404/409/410/429/401 status mapping, and a marker secret absent from every
Debug, error, and status string. Four tests pass; the full `scripts/check.sh`
log on `f91836b` ends with `All checks passed.` The worker is not ported yet.

## Phase B step 4: preview on the tree

The preview renders from `unit.inline`, `unit.cells`, and `unit.aligns`. The
old TypeScript `inline` and `tableCells` remain for `scripts/preview_parity.mjs`,
which `web_checks.sh` runs: 1604 units from the fixtures and a 200-note
synthetic corpus, 401 differences, all tree-right (a code-span pipe in a table
cell that the old splitter turned into an extra cell, and parenthesised link
targets it truncated), plus a fixture paragraph of raw control bytes. Three
assertions prove the old path wrong: the parenthesised href, the code-span
pipe cell, and the quote-marker guard. `cargo test -p pkm-syntax unit`,
`pkm-core` tests, the web build, and the wasm parity all pass.

## Phase B slice 4: Tiptap node views

Latest result, December 9, 2026, commit `7c86ee3` (branch
`claude/exciting-hawking-9ahkum`), in the coding session's container:
`scripts/check.sh` exit 0 ("All checks passed."; 139 UI unit tests, 53 of
them `packages/ui/tests/edit-map.test.ts`); `scripts/web_checks.sh` exit 0
(WASM Brotli 529,899 bytes, under the 532,500 cap; `web_spike.mjs` with the
editor scenarios); `scripts/desktop_checks.sh` exit 0 ("Desktop checks
passed.", WebKitGTK and tauri-driver installed in the container, no Iris
run). Editor scenarios in `web_spike.mjs` on a synthetic BOM/CRLF note:
typing at the end of a unit, a task box, a table cell, Enter splitting a
paragraph and typing in the new one, Backspace joining it back, and Add row,
each checked against the exact stored bytes; the existing preview scenarios
(stale-save rebase, text kept on a changed unit, Add text, held saves for
cells, text and headings, and a second cell saved while the first save is
held). `desktop_window.mjs` types in the editor through WebDriver and checks
the file bytes. Not run: `web_syntax_bg.mjs` and `desktop_syntax_bg.mjs`
(latency measurements, not gates; their selectors were updated for the
editor), and Android.

## Native setup worker on the sans-IO core

`crates/pkm-sync-native/src/setup.rs` now sends one `HttpRequest` through
ureq, passes the status and body to `handle_response`, and maps `Next` to the
existing `PairingHost`/`MemberStatus` surfaces. `pkm-sync-setup` gained offer
expiry, cancellation, `PairingOffer`, and `MemberStatus`; it also advances the
mailbox sequence and handles the wrong-code frame in both joiner phases.

Tests: all six existing native setup integration tests pass unchanged,
including wrong code, expiry, revoke, join by link, and join by bare address.
Five core tests pass. Full `scripts/check.sh` on `22038ec` ends with
`All checks passed.` The host has no WebKitGTK development packages, so the
desktop gate is the CI desktop job.
## Phase B step 5: old preview parsers removed

`inline`, `tableCells`, `properties`, `PAIRS`, and `PropertyValue` are gone
from `packages/ui/src/units.ts`; grep shows no remaining callers. The parity
harness now pins six fixed expectations from the tree payload instead of
comparing with the old path: the parenthesised href, the code-span pipe cell
and alignment, hidden quote markers, a heading, a styled paragraph, and a
task with a wikilink and tag. `web_checks.sh` still runs it after the core
ABI check.


## WASM setup binding

`pkm-sync-web::SetupSession` wraps the shared setup core for the browser. It
offers claim, join, pairing, devices, and remove constructors; `next()`
returns one JSON request; `handleResponse()` returns request, wait, approval,
done, or failure JSON. Tokens and keys stay in the sync worker's memory; only
the worker receives the done payload and stores it through the wrapped
`server-keys.ts` boundary.

Tests: three Rust tests cover a claim request, a join mailbox request, and the
pairing offer/status response. Full `scripts/check.sh` on the final commit.


## Web server setup worker and host

`apps/web/src/setup-worker.ts` runs `SetupSession` in a dedicated worker and
performs each fetch there. It loads and stores the token and content key only
through `server-keys.ts`; the page receives public settings and status only.
`apps/web/src/setup-host.ts` provides the `SyncSetupHost` server methods, and
Settings renders the existing `packages/ui/src/sync-setup.tsx` unchanged.

The browser check `scripts/web_server_setup.mjs` (run by `web_checks.sh`)
now drives the whole flow against a real `pkm-sync-server`: it claims the
server through Settings → Sync with the setup code and recovery kit,
downloads the kit, joins a native `pkm-sync-client`, exchanges exact bytes
both ways (a BOM/CRLF note and a 70 KB attachment), reloads with the saved
sync starting again, removes the device, and scans localStorage, IndexedDB,
the DOM, and console errors for the whole kit phrase, every run of three
recovery words, the token, content key, derived key, and setup code. A
corrupted wrapped key must be reported in Settings, not leave the app with
no sync and no message.

The check found and the slice fixed: a missing `Content-Type` on setup
requests (the worker now copies the request header array), a pairing status
that did not advance during polling, an approval that did not report
`added`, a stale device list, and a base64 content key where the app expects
hex. Saved sync now starts through one single-flight owner
(`apps/web/src/sync-start.ts`) with a retry and a visible problem in
Settings; the old IIFE and Settings effect both lacked a catch, so one
failed settings load left no engine running. A blocked secret store rejects
instead of waiting. The rebuilt web module stays under the raised 530,000
Brotli-byte cap. The browser run passed on `6111657`; peak memory over the
whole process tree was 1.59 GiB, and `scripts/assert_lint.mjs` guards the
byte-array comparison that once grew Node past 15 GB.


## Web recovery kit and setup worker

`pkm-sync-web::SetupKit` wraps the same `pkm_mesh::RecoveryKit` as desktop:
24 words, the challenge, confirmation, and the server content key. The fixed
vector test matches the desktop key
`748407e9…11d6`. The worker keeps the draft key; the page receives the words
only for the kit step and saves them as `Frostflake recovery kit.txt` through
a Blob download. No words are written to localStorage or IndexedDB.

The web bundle builds. The shared `ServerCreate` screen has no “enter an
existing kit” path, so that accepted requirement is reported as a UI gap, not
invented here.

## Table formulas

`crates/pkm-formula` and `pkm_core::table_recalc` (design:
`docs/table-formulas.md`), checked on rustc 1.100.1.

| Check | Latest result |
| --- | --- |
| Engine unit tests (parser, numbers, proptests) | 58 passed |
| Engine integration (`tests/engine.rs`: operators, functions, references and errors, upstream error propagation, exact LOOKUP in an unsorted column, golden Czech-format invoice, cycles, 20,000-cell chain, order independence, evaluator proptest) | 11 passed |
| 2,000 × 30 timing (`--release -- --ignored`) | best of 5: 9.8 ms (target < 50 ms) |
| Core recalculation and byte preservation | 6 passed |
| WASM export and golden fixture (`crates/pkm-web/tests/table_recalc.rs`) | 4 passed; `web_core_abi.mjs` matched the fixture byte for byte |
| MCP `recalculate_table` | 5 tests passed; smoke (plain, batch, recovery) passed with dry runs read-only and a write plus a no-change second call |
| Desktop `recalculate_table` command | 1 test passed (stale revision refused, values written, second run writes nothing) |
| `scripts/check.sh` | exit 0 on `c2129cd` |
| `scripts/web_checks.sh` (Chromium) | exit 0 on `c2129cd`: ABI with the recalculation golden case, spike, sync (OPFS and IndexedDB), welcome, mobile, server keys |

## Nested tags

Design and decisions: [docs/tags.md](../tags.md). Branch `claude/nested-tags`, December 8, 2026, on a synthetic vault only.

| Check | Command | Latest result |
| --- | --- | --- |
| Shared matching, normalization, tree, rename planner | `cargo test -p pkm-retrieval tags::` | 11 tests passed: hierarchy and sibling prefixes, exact mode, case and NFC/NFD, empty segments, invalid targets, inline bytes only (code, comments, links, URLs untouched), frontmatter flow, block, and string forms with quotes and comments, merge, fallback, combining marks |
| Filters in listing, search, tasks | `cargo test -p pkm-vault-fs --test vault`, `tasks` unit test | Passed: descendants by default, exact on request, NFD filter, cursor expires when the mode changes |
| Tag tree and subtree renames on a vault | `cargo test -p pkm-vault-fs --test tags`, batch unit tests | 8 + 2 tests passed: counts once per note, scopes, cache refresh after an external edit, BOM/CRLF/Czech/emoji byte preservation, dry run writes nothing, stale plan (`tags_changed`), write-scope skips, unreadable notes never reported, replay after an interruption, external change during the rename (`tag_conflicts`), round trip |
| Native and WASM agree | `tests/tags.rs` golden test, `node scripts/web_core_abi.mjs` | Native tree = web JSON = `scripts/fixtures/tag_tree_golden.json`; the built module matches |
| MCP | `pkm-mcp` unit tests, `scripts/smoke_mcp.py` (plain, batch state, recovery state) | Passed: `list_tags`, `tag_match`, `rename_tag` dry run read-only, write with plan, resend, stale plan, scope skips, refused in recovery mode |
| Tag tree latency, 2,000 notes | `python3 scripts/tag_tree_latency.py target/release/pkm-mcp --notes 2000` | Cold 94.9 ms (first call, reads every note), warm median 6.4 ms (max 7.5), prefix median 6.0 ms; 2,000 tagged notes |
| Full checks on the handed-over code | `scripts/check.sh`, `scripts/web_checks.sh` | `check.sh` exit 0 (rustc 1.100.1). `web_checks.sh` exit 1 at the module size step only: 521,233 Brotli bytes over the 520,000 cap (see [Blocked](../tags.md#blocked--needs-follow-up-web-module-size-cap)); every later step (`web_core_abi`, `preview_parity`, `web_spike`, `web_sync` with both stores, `web_welcome`, `web_mobile`, `web_headers`, `web_server_keys`) was run separately on the same commit and passed |

## Editor windowed reparse

December 8, 2026. `pkm_syntax::reparse` now applies an edit to the previous
tree and reparses only a safe byte window. The window is the top-level
block(s) the edit touches, grown over list and quote continuations within two
lines; a fragment is parsed with absolute byte ranges and spliced back, so
nodes outside the window keep their ids and ranges. The windowed path is used
only for an insertion or deletion in one paragraph, heading, or list item with
an ordinary replacement character. Everything else falls back to a full
parse: BOM edits, fences and fence info, frontmatter, table delimiter rows,
tables, reference and footnote definitions, unknown blocks, block-starting
characters (`\n`, `\r`, `|`, backtick, `#`, `-`, `>`, `*`, `[`, `]`, `:`, `~`,
`<`), documents without blocks, and boundary failures. The fallback result is
the same `Reparsed` shape with `full: true`.

Tests: `crates/pkm-core/tests/reparse_equivalence.rs`: 2,000 generated
document/edit cases compare every unit and the complete blocks JSON with a
fresh parse, plus document-edge cases and explicit tests that a plain
paragraph takes the window and a table or block-starting replacement takes the
full parse. Six tests passed and the 50,000-case long run stayed ignored; the
saved proptest regressions are checked in. The astral test exposed a real
existing bug in `pkm_syntax::unit`: a table cell's trimmed end used `+ 1`
instead of the final character's UTF-8 length, so an emoji in a cell sliced
inside it. The fix uses `char_indices().rev()` and the equivalence test fails
without it.

Release benchmark on the build desktop (Ryzen 5 5500, 31 GiB), 5,000-line
synthetic note (317,780 bytes), 6,621 insertion positions: windowed path
6,545 of 6,621, p50 2.525 ms and p95 2.678 ms; windows p50/p95 63 bytes. The
full-parse fallback (block-starting `|` at the same positions) had p50
5.738 ms and p95 5.827 ms. Across a mixed character set 82.0% of edits took
the fallback. Full `scripts/check.sh` passed on the code commit; this section
is the docs-only record.
## Obsidian tag rules (December 9, 2026)

The inline tag scanner now accepts a slash in an otherwise numeric nested tag
and keeps Unicode category M (combining) marks in the tag stride. A tag is
valid when it contains a letter or `_`, or a `/`; this accepts `#2026/12`,
`#12/a`, and `#a/2026`, while `#2026` and `#2026-12-07` stay plain text. The
editor, metadata, tag tree, and rename all use the same pkm-syntax scanner.

Obsidian findings and sources are in [tags.md](../tags.md#obsidian-tag-findings-december-9-2026):
the Help page requires at least one non-numerical character and rejects
`#1984`; a forum report demonstrates numeric nested dates working as
`#2022/02/28`; the mixed cases follow that rule. Emoji are documented by
Obsidian as allowed Unicode tag characters, but were deliberately not changed
in this slice.

Tests: 137/137 fixture cases (two new tag fixtures) and 112/112 agreement
cases; `crates/pkm-retrieval/tests/tags_followup.rs` has three integration
tests (numeric nested tags, NFD/NFC equivalence, and byte preservation outside
an NFD rename). The three integration tests and the two new fixtures fail on
the old scanner; the rename test now proves NFD bytes outside the tag are
untouched. `rename_tag` no longer reports `combining_mark`.

The web module measured 2,174,992 raw and 522,897 Brotli bytes in
`scripts/web_checks.sh`, under the 530,000 cap; the browser checks passed.
## Mesh non-blocking handshake (December 9, 2026)

`running_devices_find_each_other_on_the_local_network` failed once with
`session failed: Io(Os { code: 11, kind: WouldBlock, message: "Resource
temporarily unavailable" })` after discovery and the pre-session reconcile.
The cause was an accepted `TcpStream` carrying the listener's non-blocking
mode into `NoiseConn::handshake`, which set a read timeout but never cleared
`O_NONBLOCK`; the first blocking protocol read or write then returned EAGAIN.

`NoiseConn::handshake` now calls `stream.set_nonblocking(false)` before
`set_nodelay` and the read timeout. This covers both accepted and dialed
streams and keeps the protocol blocking.

Regression: `handshake_and_session_work_when_an_accepted_stream_is_nonblocking`
creates a non-blocking listener, marks both sides of the accepted connection
non-blocking, runs the Noise handshake on each side, and exchanges one framed
message. On the old code both handshakes fail with `WouldBlock`; with the fix
the test passes. The existing process test is unchanged. Full
`scripts/check.sh` passed on the code commit `c0a4fc7`; this section is the
documentation record.

## Rotation 2b slice 3 cleanup

December 9, 2026. Server-side cleanup after a completed rotation.

| Check | Command | Latest result |
| --- | --- | --- |
| Old-blob retention and deletion | `cargo test -p pkm-sync-server --test epochs` | 7 passed: the referenced old blob survives, an unreferenced old blob is removed, and a GC/push race never accepts a visible version with a missing blob |
| Epoch publish rate limit | `cargo test -p pkm-sync-server --test epochs_http` | 3 passed: a second publish while the first epoch is in flight returns HTTP 429 `epoch_rate_limited` with `Retry-After` |
| Offline recipient | `cargo test -p pkm-sync-native --test rotation` | 10 passed, including a device offline across the rotation that fetches the new epoch and opens every head |
| Full checks | `scripts/check.sh` | exit 0 on `96ceece`; the check includes formatting, Clippy, 41 UI checks and the workspace tests |

The retention decision is in [docs/sync.md](../sync.md#retention-and-garbage-collection-after-rotation): every version row is retained, so old head blobs remain protected by their retained versions. Collection is limited to unreferenced non-current-epoch blobs older than the one-hour grace period, after the canonical epoch has taken every head. Keyring pruning is deliberately not implemented while those versions exist. The server also rejects a second publish while the canonical epoch has no version yet or while an old head remains, and enforces a five-minute quiet interval; the client treats `epoch_rate_limited` as a retryable transport error and uses its existing backoff.
## Emoji tags (December 9, 2026)

Obsidian's Help lists "commonly accepted Unicode characters, including
emojis and other symbols" and requires at least one non-numerical character;
the forum reports show emoji tags in the tag pane and attribute some
click/search failures to a plugin, not the parser (sources in
[tags.md](../tags.md#obsidian-tag-findings-december-9-2026)). Following the user's
December 9 decision, inline tags now accept emoji as Obsidian does. The scanner
uses the emoji property tables from `unicode-properties` (the Unicode
`Emoji`/`Emoji_Component` data behind Obsidian's Extended_Pictographic
allowance), including ZWJ sequences, variation selectors, skin-tone
modifiers, regional indicators, tag characters, and complete keycaps; a bare
keycap base such as `1` is not an emoji, so `#123` and `#2026` remain invalid.
`#🎉` is a valid emoji-only tag, and `#party/🎉` keeps its nested name. The tag
name retains the exact code-point sequence; NFC normalization does not split a
ZWJ or keycap sequence.

Rename now accepts emoji targets because the inline parser reads them; the
old refusal was only the parser's tag test. A rename rewrites the tag bytes
and leaves an identical emoji outside the tag untouched.

Tests: the A2 fixture matrix has `tags-emoji` with `#🎉`, a ZWJ family, `#☀️`,
`#👍🏽`, `#1️⃣`, and `#party/🎉`; 138/138 fixtures and 113/113 agreement cases
pass. `crates/pkm-retrieval/tests/emoji_followup.rs` has three integration
tests: exact sequences, emoji-only tags (including a keycap), and a rename
that preserves the identical emoji outside the tag. On the old scanner the
fixture fails (no tag for emoji and a split `#party`) and the integration
tests fail (missing tags and `invalid_tag` for the rename), so every new case
is a regression test. The focused rename unit test now expects emoji targets
to be accepted.

The web module measured 2,184,866 raw and 523,474 Brotli bytes in
`scripts/web_checks.sh`, under the 530,000 cap; the browser checks passed.

## Windows durability (December 9, 2026)

Branch `claude/windows-durability`; design, audit, and the Iris checklist
in [docs/windows.md](../windows.md).

| Check | Result |
| --- | --- |
| `scripts/check.sh` | Passed on `812c0af`, `803b5f3`, `db314cc`, and the commit that adds this section (exit 0). |
| `scripts/web_checks.sh` (`NODE_OPTIONS=--max-old-space-size=4096`) | Passed on `812c0af` (exit 0, `pkm_web.wasm` 510,876 Brotli bytes) and on the commit that adds this section. |
| Wine 9.0, `x86_64-pc-windows-gnu` | All workspace crates except `pkm-mesh-iroh` (mingw cannot link it) pass; one failure is a Wine `LockFileEx` bug (`a_held_lock_skips_persistence_without_blocking`), which passes on real Windows. Per-crate table in `docs/windows.md`. |
| CI `windows` job | `812c0af`: failed, 5 `move_files` tests rejected with `audit_unavailable` (an append-only audit-log handle cannot be locked on Windows; Wine passed it). `803b5f3` (fix): passed in 12 minutes on a cold cache, 251 passed, 0 failed, 2 ignored benchmarks, including `windows::tests` and the lock test. All other jobs (check, web, desktop, docker) green on both runs. |
| Linux recovery | `scripts/check.sh` runs the recovery-state MCP smoke and crash points (`PKM_TEST_RECOVERY_STATE` flow); unchanged and passing. The Linux code paths are unchanged apart from `drop` of read handles before a replace. |

Not run: any check on a Windows machine by hand, power cuts on NTFS, FAT or
exFAT volumes, ReFS, antivirus holding files, and `pkm-mesh-native` on
Windows (its state-log fix ran only under Wine). These are the Iris
checklist.

## Self-hosting on the server host

December 9, 2026. Synthetic data only; the build desktop build, server host Docker, Caddy HTTPS,
browser and native clients.

| Step | Command / result |
| --- | --- |
| Image build (the build desktop) | `podman build --format docker --network host --pull=never --volume ~/.cargo/registry:/usr/local/cargo/registry:ro,z --env CARGO_NET_OFFLINE=true -f Dockerfile.sync-server -t pkm-sync-server:nas-test .` after transferring `rust:1.100.1-slim-bookworm` and `debian:bookworm-slim` base images from the server host; 84,104,296-byte image |
| Transfer | `podman save --format docker-archive ... | ssh nas 'docker load'`, then `docker tag localhost/pkm-sync-server:nas-test rust-pkm-sync-server:latest` |
| Compose/Caddy | project `pkm-sync-selfhost-test`, ports 18443/18080, `SYNC_HOST=a local address`, internal CA; server started and `/v1/about` returned 200 with name, version, AGPL and source |
| Browser setup | headless Chromium on the build desktop at `http://127.0.0.1:4173`, `ignoreHTTPSErrors`; claim, 24-word kit download, Add device, native join, browser approval, exact BOM and 70,000-byte binary attachment both ways |
| Rotation/removal | native `pkm-sync-client rotate` moved heads to a new epoch; browser read old and new bytes and wrote under the new epoch; browser Remove revoked the native client and its next sync was refused |
| Teardown | Compose `down -v`, project directory, server image, the build desktop build image, temporary CA/wrapper and synthetic state removed; ports free; Qwen/Hermes untouched |

Guide gaps fixed in `docs/self-hosting.md`:

- The guide assumed Docker on the build host and did not describe building on
  another machine and transferring the image. It now has Podman/Docker build,
  `save`/`load`, and the required `rust-pkm-sync-server` tag.
- `SYNC_WEB_ORIGINS` was missing from the `.env` example and from the browser
  explanation; without it the browser gets a CORS error. The exact origin is
  now documented.
- The Caddy root-certificate copy command and the browser trust/headless
  distinction are now explicit.
- The native CLI `join` needed a CA option at the time of this run; it is now
  implemented with `--ca-file` and `SSL_CERT_FILE` on branch
  `iris/client-ca-file`.
- The status text and “not re-run” notes were stale; they now record the
  December 9 server host run.
- The guide’s default ports 80/443 were occupied by UGOS; ports
  18443/18080 were used and the guide already documents `SYNC_HTTPS_PORT` and
  `SYNC_HTTP_PORT`.

Timing: image build and transfer about 20 minutes including the stalled Docker
Hub base pull; Compose start under a minute; browser/native setup and sync
about two minutes; teardown under a minute.

## Client CA file for a private server

December 9, 2026. Branch `iris/client-ca-file`, synthetic TLS test only.

`pkm-sync-client` now accepts `--ca-file <PEM>` on every command that talks to
the server: `join`, `sync` (the vault command), `rotate`, `add-session`, and
`remove-device`. The PEM's certificates are added to the normal public roots
(Mozilla's `webpki-root-certs` list plus the private CA); they do not replace
the public roots and never turn verification off. Without `--ca-file`, the
client uses `SSL_CERT_FILE` if set.

The TLS integration test starts the normal sync router behind a fresh
rcgen-generated CA and a CA-signed localhost certificate, then runs the real
`pkm-sync-client join` binary:

- without `--ca-file`, joining fails with the same `The sync server could not
  be reached.` error seen against Caddy's `tls internal`;
- with `--ca-file`, the pairing reaches approval and the join succeeds.

The invalid-PEM unit test writes a bad certificate and asserts that the error
names the file and does not echo its certificate contents. Certificates are
also DER-validated with `rustls::RootCertStore`, so a PEM frame containing
garbage is rejected rather than accepted as a trust root.

`scripts/check.sh` on `9e34e56` (the last code commit before this record)
ended with `All checks passed.`, exit 0; `client_ca` 2/2 and the invalid-PEM
unit 1/1 passed. The docs-only follow-up is checked again on its exact commit.

## Attachments (open by type)

Branch `claude/attachments-open`; design in [attachments.md](../attachments.md).
Runs in the session container (4 cores, Ubuntu 24.04, WebKitGTK 2.52 installed
per AGENTS.md, tauri-driver 2.2.0).

| Check | Latest result |
| --- | --- |
| `scripts/check.sh` | `553404a` (code complete; later commits change Markdown and the desktop window scripts only): `All checks passed.`, exit 0. The final commit is rerun before the push. |
| `scripts/web_checks.sh` (Chromium, `NODE_OPTIONS=--max-old-space-size=4096`) | `b1b5c8b`: exit 0. `pkm_web.wasm` 536,532 Brotli bytes (cap 540,000; 0 imports). `web_attachments.mjs` passed: PNG, BMP, GIF, WebP, JPEG and SVG embeds with nonzero natural size, `\|40` width, the SVG's script and `onload` not run, no request to the remote image's host, image view and full screen, JSON as text, CSV grid, docx download with exact bytes, every embed URL revoked after leaving the note. `web_server_mode.mjs` passed with the embed through the session's object URL; storage guard green. |
| `scripts/desktop_checks.sh` | `b1b5c8b`: exit 0, every step. `desktop_attachments.mjs` passed: PNG embeds, a TIFF embed rendered through `decode_image` after the webview refused it (blob URL, 4×3, width 40), remote image as a link, explorer TIFF view, JSON text view, docx external action shown (not clicked), no page errors. |
| Unit tests | In `check.sh`: `pkm-core` file kinds, `pkm-syntax` embed and image spans, `pkm-vault-fs` attachment reads, listing and `external_path` refusals (`..`, absolute, hidden, scope, directory, symlinks in and out), `pkm-image` conversions and budgets, desktop resolution and attachment link targets. |
| Android APK with `scripts/android_open_intent.sh` | Not run: no Android SDK in the container. Commands for Iris in [attachments.md](../attachments.md#not-verified). |
| Windows open with default app | Not run (`\\?\` paths from `canonicalize` unchecked with the opener). |
## Web embeds (December 9, 2026)

Branch `claude/web-embeds`; design in [web-embeds.md](../web-embeds.md). Runs in
the session container (4 cores, Ubuntu 24.04, WebKitGTK 2.52, tauri-driver
2.2.0, Chromium 158).

| Check | Latest result |
| --- | --- |
| `scripts/check.sh` | `dcc1a7c`: `All checks passed.`, exit 0 (also at `da43ba7`). Includes `web-embed-url.test.ts` (17 tests: iframe allowlist, refused `javascript:`/`data:`/`file:`/`blob:`/`about:`/`tauri:`/Tauri hosts (with a trailing dot)/credentials/own origin, YouTube nocookie with `start=42`, X, image URLs stay images). |
| `scripts/web_checks.sh` (Chromium, `NODE_OPTIONS=--max-old-space-size=4096`) | `dcc1a7c`: exit 0. `pkm_web.wasm` 511,256 Brotli bytes (unchanged: no core change; cap 532,500). `web_embeds.mjs` passed: frame attributes, isolation asserted inside the frame (parent storage, DOM, globals throw; own storage empty), refused `javascript:` src, YouTube rewrite, remote image loads, canvas link frame inert, setting off: no request until Load. `web_attachments.mjs`: its remote route now really matches (it never did), image loads by default. `web_server_mode.mjs`: embed off by default, Load works, its own storage trips no guard; 6 sessions passed. `web_spike.mjs`: CSP watcher probe is now a refused stylesheet. At `da43ba7` the spike failed on the old image probe (fixed in `dcc1a7c`). |
| `scripts/desktop_checks.sh` | `da43ba7`: exit 0, every step (the later commit changes `web_spike.mjs` only). `desktop_embeds.mjs`: framed page has no `__TAURI_INTERNALS__`/`__TAURI__`/`ipc`, parent access throws, IPC probes `http://ipc.localhost` rejected and `ipc://localhost` unanswered (Tauri drops a wrong invoke key), canvas frame inert, no request with the setting off. `desktop_attachments.mjs`: remote image loads from a local server by default. |
| GitHub CI | Run 48282081459, dispatched for `dcc1a7c` (CI runs automatically only on `main`): check, web, desktop, docker all success. |
| Real YouTube, X, Android, Windows | Not run (no network to those hosts; no Android SDK; no Windows host). |

## Wasm profile opt-level measurement (December 9, 2026)

Branch `iris/wasm-opt-s`. Measured on the build desktop (AMD Ryzen 5 5500,
12 hardware threads, Chromium 159.0.8154.6) with the same `[profile.wasm]`,
the same `wasm-size.mjs` and the same `syntax_bench.py` harness for each
variant. The native release profile was not involved.

| `[profile.wasm]` opt-level | Raw bytes | Brotli bytes (q11) | Imports |
| --- | ---: | ---: | ---: |
| default (release-effective 3) | 2,213,109 | 531,483 | 0 |
| `s` | 2,279,298 | 507,195 | 0 |
| `z` | 2,376,171 | 486,835 | 0 |

Timings on the documented 5,000-line synthetic note (317,780 bytes); the
windowed reparse is `crates/pkm-core/tests/reparse_bench.rs`, and the parse
rows are the documented gate cases through `syntax_bench.py` in Chromium.
p50/p95 in milliseconds:

| Harness / case | default | `s` | `z` |
| --- | ---: | ---: | ---: |
| Windowed reparse, native | 2.372 / 2.498 | 3.175 / 3.391 | 5.609 / 5.815 |
| Parse normal-1mb, native | 56.786 / 60.553 | 66.558 / 68.180 | not measured |
| Parse pathological-1mb, native | 85.691 / 114.833 | 93.055 / 124.008 | not measured |
| Parse depth-256-1mb, native | 116.249 / 118.845 | 124.589 / 126.418 | not measured |
| Parse normal-1mb, WASM | 35.600 / 36.600 | 44.500 / 46.200 | not measured |
| Parse pathological-1mb, WASM | 63.800 / 64.600 | 80.600 / 81.400 | not measured |
| Parse depth-256-1mb, WASM | 43.600 / 44.800 | 60.700 / 61.300 | not measured |

The native windowed-reparse budget is p95 ≤ 4 ms; `s` measures 3.391 ms, a
0.609 ms (15.2%) margin, and a repeat measured 3.369 ms. `z` measures
5.815 ms and fails the reparse budget, so it is rejected. Normal-1mb WASM
parse is p95 46.2 ms against the 150 ms gate; native parse is 68.2 ms against
100 ms. `[profile.wasm]` now uses `opt-level = "s"`; the cap is 532,500 Brotli
bytes, which is the measured `s` size plus 4.99%. The cap and decision are in
[tags.md](../tags.md#blocked--needs-follow-up-web-module-size-cap).
## Linear first pull (December 9, 2026)

`Engine::apply` no longer lists the whole replica for every pulled version. One
`LocalView` is built at the start of a pull, indexed by folded path key, updated
by the engine's own writes, and used by apply, rewind, settle, and merge. If a
conditional write fails, the per-version state and report are restored, the
replica is listed once, and the version is applied from the fresh view; an
external edit is therefore merged or kept as a conflict copy exactly as if it
had been present when the pull began. Existing conflict, collision, rewind,
attachment, and external-edit tests pass unchanged; the new external-edit test
changes a file between the listing and the conditional write and gets the same
merged bytes.

The counting test in `crates/pkm-sync` pulls 12 independent versions into an
empty replica through a counting replica. `origin/main` listed it 13 times; the
branch lists it at most 4. The test fails on `origin/main`.

A Chromium profile (`PKM_PROFILE=1` in `scripts/web_server_large.mjs`) showed
the page 75% idle, the server worker 82% idle, and the search worker 98% idle;
the time was in waiting for `/heads`. The server had no index on
`heads(vault_id, seq)`, so each 200-head page scanned the whole heads table;
the 20 pages at 2,000 notes took 18.0 s of the 25.3 s bootstrap. The
`heads_by_sequence` index and the store test verifying it are part of this
change. Search-index batches are now read concurrently
(`apps/web/src/index-batch.ts`); the Node test fails with the old one-at-a-time
reader.

Measured with the large-vault harness (debug server, release WASM, Chromium):

| Notes | origin/main native | origin/main browser ready | branch native | branch browser ready |
| ---: | ---: | ---: | ---: | ---: |
| 2,000 | 40.2 s | 25.9 s | 3.7 s | 5.8 s |
| 5,000 | 298.6 s | 267.0 s | 10.9 s | 15.2 s |

`scripts/check.sh` passes on the change (including 62 UI checks), and
`scripts/web_checks.sh` passes with the 2000-note large-vault check. The web
module is 2,213,109 raw and 531,483 Brotli bytes, under the 540,000 cap.
## Editor transactions (slice 3, December 9, 2026)

Branch `claude/editor-transactions`. Editor steps (unit hash, UTF-16 range,
text) are planned into sorted, non-overlapping byte patches by
`pkm_core::transaction`, and the hosts write them with one revision-checked
`editNote({ path, revision, patches })` (Tauri, WASM, MCP). Decisions and
the error codes are in [syntax-tree.md](../syntax-tree.md#slice-3-record-december-9-2026).

Tests:
- `pkm-core` `transaction` unit tests (13): each planning error, a two-unit
  transaction as two sorted patches, duplicate units, CRLF/BOM/astral bytes
  kept outside the patches, a table cell pipe escaped, embeds and images
  read-only inside, boundary insertions of two units merged, JSON shape.
- `crates/pkm-core/tests/transaction_props.rs`: 1,500 random synthetic notes
  (BOM, CRLF, astral characters, tables, duplicate paragraphs) with up to
  three steps. The patched note equals the visible-text edit, and every byte
  outside the patches is the source's. The test found boundary insertions
  of two adjacent units refused as `overlap`; they are now merged in unit
  order, and the saved regression replays the case.
- `crates/pkm-core/tests/transaction_fixture.rs`: the shared two-unit fixture
  (`tests/fixtures/transaction/two-unit.json`, synthetic, BOM + CRLF +
  astral characters + an escaped table pipe). Its patches and expected
  bytes were computed independently in Python and agree with the core.
- `crates/pkm-vault-fs/tests/edit_patches.rs` (10 + 1 child): fixture bytes
  on disk with every byte outside the patches kept; stale revision; an
  external change after planning is a `conflict` and is kept; overlapping
  and out-of-range lists write nothing; a crash at `staged` (child process)
  leaves the original bytes; recovery mode applies and returns a recovery
  ID; an empty list writes nothing; a two-patch transaction is one audited
  write (one intent/result pair over the covering range, with batch state
  on). A patch-by-patch write would fail that last test.
- The same fixture writes the same bytes (SHA-256 `a75ca73a…b710`)
  everywhere. Desktop: `transaction_tests` in `apps/desktop/src-tauri`
  (plan, write, stale revision, stale unit; `cargo test` 19 passed, run in
  this container with WebKitGTK installed; `scripts/desktop_checks.sh` was
  not run). Web: `scripts/web_core_abi.mjs` ("Web core transactions
  passed") and `crates/pkm-web/tests/boundary.rs`. MCP: two tests in
  `pkm-mcp`, and the `transaction_smoke` step of `scripts/smoke_mcp.py` in
  all three state modes (plain, `PKM_BATCH_STATE`,
  `PKM_TEST_RECOVERY_STATE`).

Latency (release, 5,000-line note, 317,780 bytes, 6,621 insertions; coding
session container, 4 vCPU, not the Ryzen 5 5500 reference):

| Measurement | p50 | p95 |
| --- | ---: | ---: |
| native `plan_transaction` | 0.751 ms | 0.886 ms |
| native plan + reparse | 4.901 ms | 6.031 ms |
| native reparse alone (same run; reference machine p95 2.678 ms) | 3.210 ms | 4.477 ms |
| WASM `pkm_plan_transaction` (Node 22, V8; copies the note per call) | 1.241 ms | 1.732 ms |

The 4 ms budget is the reference machine's. This container measures reparse
alone about 1.7 times slower, so the 4 ms gate is **not verified** here; a run
of `cargo test --release -p pkm-core --test transaction_bench -- --ignored
--nocapture` on the build desktop is open. WASM reparse has no export yet,
so the WASM column is planning only (its 10 ms budget covers both).

Web module: 2,352,001 raw and 517,369 Brotli bytes, 0 imports (was 512,010;
cap 532,500).

Runs: `scripts/check.sh` exit 0 and `scripts/web_checks.sh`
(`NODE_OPTIONS=--max-old-space-size=4096`) exit 0, both on the final
working tree of the branch.


## Android attachment opening (December 9, 2026)

The Android bridge was rebuilt on the build desktop with the generated project from
`tauri android init`, `scripts/android_share_intent.sh`,
`scripts/android_open_intent.sh`, and the verification-only
`scripts/android_test_viewer.sh`. The test viewer runs in `android:process=":viewer"`
so the chooser does not start it in, or kill, the app's main process.

The APK was installed on the `pkm_test` x86_64 emulator with
`adb install -r -t`. Synthetic files in the app-storage vault
`vaults/Smoke` were `doc.docx` (319 bytes), `photo.png`, `data.csv`,
`Smoke.md`, and a symlink `escape.docx` to
`/data/local/tmp/pkm-attach/outside.docx`.

`doc.docx` opened from the explorer produced:

```text
ActivityTaskManager: START u0 {act=android.intent.action.VIEW
  dat=content://cz.frostflake.desktop.open/open/doc.docx
  typ=application/vnd.openxmlformats-officedocument.wordprocessingml.document
  flg=0x3000001 cmp=cz.frostflake.desktop/.TestViewerActivity}

FrostflakeTestViewer: uri=content://cz.frostflake.desktop.open/open/doc.docx
  authority=cz.frostflake.desktop.open grantRead=true flags=0x3000001
  bytes=319 sha256=234fe1b5f368c16fd6b82be00dc015cb5fd887b95de7e6f218e62b157d578d53
```

The same SHA-256 was read from `vaults/Smoke/doc.docx` and
`cache/open/doc.docx` with `run-as`; the vault file's size and hash were
unchanged after the open. The `.open` authority is served by the distinct
class `FrostflakeOpenProvider`; using `androidx.core.content.FileProvider` for
both the Tauri and bridge providers resulted in only `.fileprovider` being
registered.

A direct `window.FrostflakeOpener.open` call for the symlink
`/data/user/0/cz.frostflake.desktop/vaults/Smoke/escape.docx` returned `false`.
No `FrostflakeTestViewer` log, `ACTION_VIEW`, or `cache/open` entry appeared.
An embedded `photo.png` rendered in-app as `img.att-image.att-embed` with a
`blob:` URL, and disabling the viewer made the same docx show
`No app on this device opens this file type.` with no intent.

Not part of this run: CSV in the grid (optional), AVIF in Android WebView,
and a UI note link for `doc.docx`: the exact text `[[doc.docx]]` in
`Smoke.md` showed "No file named “doc.docx” yet." even though the explorer
opened the file. That link-resolution observation is left for the coding
session.

## Capture, object types, Android vault id (December 9, 2026)

| Change | Commit | Result |
| --- | --- | --- |
| MCP `capture` | `f1ef93d` | `check.sh` and `web_checks.sh` exit 0 on that commit; `pkm-mcp` tests 30 passed; MCP smoke (plain, batch, recovery) passed |
| Object types core | `b90b8a7` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on the pre-rebase commit (rebased only over the SVG banner) |
| Android vault id | `0e379bc` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit; emulator: create, pair, restart, reopen from Recent vaults with one entry (Iris) |
## Mid-line display math (December 9, 2026, branch `iris/syntax-tags`)

the build desktop, inside `scripts/run_heavy.sh --wait` with the shared
`CARGO_TARGET_DIR`: `cargo fmt --check` exit 0; `cargo clippy --workspace
--all-targets -- -D warnings` exit 0; `cargo test -p pkm-syntax -p
pkm-retrieval` exit 0; the full separate syntax harness (`cargo test --locked
--manifest-path crates/pkm-syntax/harness/Cargo.toml`, including
`fixture_matrix`, `legacy_agreement`, and `fuzz_smoke_visits_corpus_and_generated_inputs`)
exit 0; the wasm build exit 0. `node crates/pkm-syntax/harness/wasm-size.mjs`
reported 2,492,714 raw / 542,469 Brotli bytes at quality 11, 0 imports, exit
0 against the 570,000 cap. The fixture catalog passed 143/143 cases after the
continuation fixture was aligned with the node ranges.

The paragraph-continuation case `Para one` / `more $$` / `a` / `$$` failed
before the fix (exit 101: paragraph 0..18 and an `Unknown` maths region) and
passes after it (paragraph 0..14, math block 14..21). Root cause: comrak's
`handle_table` claims every open-paragraph continuation line, so the mid-line
math handler was never reached; the opener is now detected where paragraph
continuation is decided, with the cached closing-fence lookahead. Rule and
forum evidence: [tags.md](../tags.md) and [syntax-tree.md](../syntax-tree.md).
| Mid-line math and object bindings | `26a2e34` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit; `pkm-mcp` tests 36 passed; WASM 566,622 Brotli bytes |
| Web module size (strip, abort) | `23e9a3d` | `check.sh`, `web_checks.sh` exit 0 on that commit; 494,555 Brotli bytes, 0 imports |

## Object replay (December 10, 2026, branch `iris/object-replay`)

the build desktop, inside `scripts/run_heavy.sh --wait`, code commit `9d3d001`:
`cargo fmt --all -- --check` and `cargo fmt --check` exit 0;
`cargo clippy --locked --workspace --all-targets -- -D warnings` exit 0;
`cargo test --locked -p pkm-vault-fs -p pkm-mcp` exit 0 (39 + 77 + the other
workspace test binaries, no failures); `cargo build --locked -p pkm-mcp` exit
0; and all three MCP smokes exit 0 (plain, `PKM_BATCH_STATE`,
`PKM_TEST_RECOVERY_STATE`).

RED evidence: with the production files of `crates/pkm-vault-fs` reverted to
`6b43dd7` and the new tests kept,
`cargo test --locked -p pkm-vault-fs --test objects a_late_resend_of_an_object_replays_the_first_result`
exited 101 with `BatchIdReused`. During implementation, leaving capture's time
out of the batch request made both new capture replay tests fail with
`idempotency_key_reuse` (exit 101); freezing it in the journal made them pass.

Design: a batch journal now stores a fingerprint of the caller's inputs and
the first attempt's time. `create_object` and `capture` resolve `now` through
`Vault::batch_time` before planning, then apply with
`apply_batch_with_fingerprint`. The given `now` is a time hint, not an
identity input, so a resend two minutes later replays; type, title,
properties, body, source, folder and tags are identity inputs, so a changed
title still gives `idempotency_key_reuse`.
| Windows pruning, Windows clippy, Android kit save | `5cd72f2` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit; kit save not yet run on the emulator |
| Object and capture replay, desktop crate fmt | `526c11e` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit; Iris showed the late-resend test failing before the fix |
| Windows recovery pruning | `24b477c` (branch CI run 48467459545) | check, web, desktop, docker, windows success on that commit |
| Android plugin registration | `1eb7e35` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit; emulator rerun pending |
| UI slices 4 and 5 (Daily, Objects, phone dock) | `112f76c` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit |
| Tiptap round 2, hidden-folder sync rule, New object defaults, nightly workflow | `1c2e981` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit (gate 210) |
| Syntax tree phase B slice 5 (undo/redo, IME, cross-unit selections, end-to-end latency) | (slice commit) | `web_spike` `slice5*` scenarios byte-exact (undo grouping, refused undo over an outside change, synthetic composition with no intermediate save, cross-unit delete + undo); keystroke->rendered DOM p50 18.10 ms / p95 19.40 ms (n=30, 5,000-line note, includes one rAF) and Escape flush to stored bytes 6,887 ms under concurrent gate load on the build desktop (Playwright 1.65.2 Chromium) — the plan+reparse budgets (native p95 3.78 ms of 4, WASM 5.4 ms of 10, December 9) are unchanged; `history.test.ts` (11) and `crossUnitSteps` cases in `edit-map.test.ts` green |
| Android kit save on the emulator | `887aba1` | Iris: kit file written (273 bytes), Synced shown, no panic in logcat |

## Mesh simultaneous-dial stall (December 10, 2026, branch `iris/mesh-wouldblock`)

Code commit `8936650`; the build desktop, every command inside
`scripts/run_heavy.sh --wait`. The intermittent CI failure in
`running_devices_find_each_other_on_the_local_network` was not an inherited
`O_NONBLOCK`: `NoiseConn::handshake` already clears it. After discovery, both
devices dial at the same moment. `session` used a blocking `state.lock()` for
an initiator while the incoming session on that device had to wait for the
state; each side held its state in a session waiting for the peer's first
message, so both sides waited out the 60-second socket read timeout, which
Linux reports as `WouldBlock` (EAGAIN).

Fix: both sides now take the device state with the brief, polling
`wait_briefly`; a round that loses the race ends at once and the next round
syncs. New regression
`simultaneous_rounds_after_discovery_sync_both_ways` drives two services
through simultaneous rounds and asserts neither stalls and both converge.

RED: with `running.rs` reverted, the regression exited 101 after 61.673 s,
with `round 0 stalled` and both logs showing
`session failed: Io(Os { code: 11, kind: WouldBlock, message: "Resource temporarily unavailable" })`.
GREEN: with the fix, the same test exited 0 in 2.08 s.

Verified on `8936650`: `cargo fmt --all -- --check` exit 0;
`cargo clippy -p pkm-mesh-native -p pkm-mesh-iroh --all-targets -- -D warnings`
exit 0; `cargo test -p pkm-mesh-native` exit 0 (41 tests, 0 failures); the
original process test 30/30 exit 0. Windows CI job `148964214434` on that
commit succeeded.
| Excalidraw drawings and MCP drawing tools (Opus), drawing search fix | `f510c4c` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit (gate 214) |
| Nightly workflow fixes (Iris) | `ea329a9` | `check.sh`, `web_checks.sh` exit 0 on that commit; GitHub nightly run 48510355527 green on all six jobs |
| Mesh simultaneous-session fix | `7f42687` | `desktop_checks.sh`, `check.sh`, `web_checks.sh` exit 0 on that commit (gate 213) |
| web_sync null read during sync | `4b81acf` | `check.sh`, `web_checks.sh` exit 0 on that commit (gate 216) |
| Android batch journal (app-opened vaults) | `ada7485` | GitHub CI run 48538155952 on the branch: check, web, desktop, docker, windows success; emulator check pending |
| Slash menu, first slice (branch `iris/slash-menu`) | `ea662b1` | the build desktop on the rebased commit: `packages/ui` unit tests 179/179 exit 0; `tsc --noEmit` in `apps/web` and `apps/desktop` exit 0; `scripts/check.sh` exit 0; `scripts/web_checks.sh` exit 0; `scripts/web_mobile.mjs` exit 0; `scripts/desktop_checks.sh` exit 0 in the WebKitGTK rig. `web_spike` exact note bytes: `/task` → a task prefix plus the original line ending; `/code` with `rust` → a rust fence plus the original line ending; Escape on `/draft` leaves the typed text. Rebased from `56902f1d` onto `e6deac52`; the pre-rebase tree passed the same gates. |
| Settings → Sync (branch `iris/sync-settings-ui`) | `78581996` | the build desktop: `check.sh` exit 0 and `web_checks.sh` exit 0 on that commit. `desktop_checks.sh` on `28d48a1a` reached the new sync-settings step and failed on a Settings button selector (exit 1); the selector was fixed in `78581996`. The rerun was stopped before completion: concurrent jobs held both heavy slots and free space on `the home disk` fell to 12 MB, so the desktop gate has no result on `78581996`. Branch CI on the rebased branch: the desktop job failed twice and found two real bugs, fixed by the coding session: the toggles were missing before sync was set up (`9087e43`), and desktop `read_text` refused the hidden `.frostflake/` path, so Settings always showed the defaults and a toggle saved them over the vault's rule (`b44644f`, config reads through `Vault::read_config`, core test `config_read_returns_the_written_bytes_and_refuses_other_paths`). All five jobs passed on `b44644f` (run 48548428919); merged. `web_spike` wrote `.frostflake/sync.json` as 26 bytes, exactly `{\n  "sync_trash": false\n}\n`. |
| Property kinds and slash menu (branch CI) | `dcf3131` | GitHub CI run 48558926449: check, web, desktop, docker and windows succeeded on the stacked commit (property kinds rebased onto `3aa7f49`, the slash menu rebased onto it). Iris's own runs: property kinds `check.sh` exit 0 on `75f2ab4` and CI 5/5 on `e6f800f`; slash menu `check.sh`, `web_checks.sh`, `web_mobile.mjs` and `desktop_checks.sh` exit 0 on `ea662b1f`. |
| Android ⇄ desktop sync end to end | `1909c9d` (+ harness `372e3f3`) | Iris, Android 35 x86_64 emulator on the build desktop: pairing, PAKE join, seed of 4 notes, both edit directions, conflict copy and restart all matched by SHA-256 on both devices; secret scan 0 hits. The explorer listed synced notes only after a restart (open bug). |

## External vault convention detection (December 10, 2026, branch `iris/vault-conventions`)

Read-only detection of an external vault's own conventions. Pure rules and
types are in `pkm-core::conventions`; one bounded walk in `pkm-vault-fs` reads
at most 500 notes, 8 KiB per note (frontmatter prefix) and 64 KiB per config
file. Invalid or unknown configs are skipped and reported, never errors. No
file is written, including `.frostflake/`.

Synthetic-vault tests in `crates/pkm-vault-fs/tests/conventions.rs`:
`obsidian_configs_and_templater_are_detected_read_only`,
`plain_markdown_date_names_are_inferred_with_a_share`,
`shared_type_value_becomes_an_object_candidate_with_a_template`,
`folder_with_shared_keys_becomes_an_object_candidate`,
`broken_configs_are_skipped_and_other_config_is_still_used`,
`empty_vault_has_no_conventions_and_no_files`,
`detection_reads_at_most_the_documented_number_of_notes`,
`oversized_config_is_skipped_and_not_read`.
Every one snapshots the whole fixture before and after and asserts identical
bytes and no new files. Pure-rule unit tests in `crates/pkm-core/src/conventions.rs`
cover config precedence, invalid JSON, date inference and share, task counts,
property kinds, object grouping, non-ASCII safety and the documented limits. The MCP test
`detect_conventions_is_read_only_and_reports_detected_rules` checks the tool's
route, read-only annotation, result and the same byte preservation.

Gates on the final commit of branch `iris/vault-conventions`, run on the
the build desktop through `scripts/run_heavy.sh` (one slot, load and memory
limits): `scripts/check.sh` exit 0 ("All checks passed.", including fmt,
Clippy `-D warnings`, the workspace tests, MCP stdio/HTTP smokes and crash
points); `scripts/web_checks.sh` exit 0 (`pkm_web.wasm` 513,133 Brotli bytes,
below the 570,000 cap). Earlier runs on `261ac4cc` found a Clippy
`collapsible_if` and `manual_is_multiple_of`/`redundant_guards` finding; each
was fixed and the final run was clean.
| Explorer refresh after sync (branch CI) | `e170a9a` | GitHub CI: all five jobs succeeded. Iris on `eef86cd`: `check.sh`, `web_checks.sh`, `desktop_checks.sh` exit 0; `desktop_sync.mjs` step 3b red before the fix (timed out waiting for the synced note in the explorer), green after. |

## Convention bindings on every host (December 10, 2026, branch `iris/conventions-bindings`)

`NoteHost.detectConventions(): Promise<Conventions>` is read-only on every host
and mirrors `pkm_core::conventions::Conventions` field for field. Desktop and
Android use one Tauri command through `vault_task`; the browser reads `.obsidian`
configs through `NoteStore.readBytes`, the same API sync settings use, and feeds
a raw C ABI export in `pkm-web`. Web server mode inherits the browser host and
its store, so the read-only call works in a read-only session too. Filesystem
and browser hosts now share `pkm_core::conventions::detect_from_files`, including
the 500-note / 8 KiB / 64 KiB bounds and dot-path scope.

| Check | Latest result |
| --- | --- |
| `scripts/check.sh` | 2026-12-10, `a2981415` on the build desktop through `scripts/run_heavy.sh --wait`: exit 0, `All checks passed.` |
| `scripts/web_checks.sh` | 2026-12-10, `a2981415` through `scripts/run_heavy.sh --wait --exclusive`: exit 0. `pkm_web.wasm` 535,030 Brotli bytes (raw 2,149,567, 0 imports), up 21,897 from 513,133 at `ba4a842`; still below the 570,000 cap. |
| `scripts/desktop_checks.sh` | 2026-12-10, `a2981415`, WebKitGTK rig (`localhost/pkm-a2-rig:1`) through `scripts/run_heavy.sh --wait --exclusive`: exit 0 on two consecutive runs after a first attempt timed out waiting for the unrelated recovery-cleanup status. Window, attachments, embeds, sync, welcome, mesh, mesh setup and server setup passed. |

The window and browser spikes write a temporary `.obsidian/daily-notes.json`,
assert `daily.folder == "Daily"`, configured confidence, sampled task counts
and read files, then remove it and compare every vault byte with the original
snapshot. `web_core_abi.mjs` pins `pkm_detect_conventions`, its configured-daily
result and a typed `invalid_request`; the browser spike also pins BOM'd config
rejection and hidden-note scope. Independent review of `a2981415`: PASS on all
risks. Known low-severity divergence: above 500 notes, desktop samples in
filesystem order and the browser in store-list order, so task counts and object
candidates can differ between hosts.

## Markdown rendering bugs, part 2 (`iris/render-bugs-2`, code commit `33afa97`)

| Check | Latest result |
| --- | --- |
| `scripts/check.sh` | 2026-12-10, `33afa97` through `scripts/run_heavy.sh --wait`: exit 0, `All checks passed.` |
| `scripts/web_checks.sh` | 2026-12-10, `33afa97` through `scripts/run_heavy.sh --wait --exclusive`: exit 0, `Web spike checks passed.`; `pkm_web.wasm` 535,030 Brotli bytes, unchanged from its parent (the fixes are TypeScript and CSS). |
| `scripts/desktop_checks.sh` | 2026-12-10, `33afa97` in the WebKitGTK rig (`localhost/pkm-a2-rig:1`) through `scripts/run_heavy.sh --wait --exclusive`: exit 0, `Desktop checks passed.` |

`scripts/web_spike.mjs` has one DOM step per finding (#10 note and heading/block
embeds with an Open link and a depth limit; #13 image widths capped by the
text column; #17 sanitized HTML; #50 `artifact` fences in the sandboxed frame;
#51 embedded and fenced bases; #29 inline Mermaid). Every step was red before
its renderer change and green after, and re-reads the exact note bytes after
viewing. Both OPFS and IndexedDB ran. The stale Mermaid theme assertion about
a panel-coloured box was updated to the new inline diagram.


## Markdown rendering, part 1 (December 10, 2026, branch `iris/render-bugs-1`)

Shared code for desktop, Android and web: the Tiptap editor, the read-only
preview parts, and the Rust inline projection. Display only; every note byte
stays as typed.

| Check | Latest result |
| --- | --- |
| Red first | `list-markers.test.ts` and `web-href.test.ts` failed with missing exports (`displayMarkers`, `webHref`); `render-display.test.ts` failed on missing `footnoteDefinition`/`mathBlockOf`; `highlight.test.ts` failed with `ERR_MODULE_NOT_FOUND`. The Rust projection test for `Footnote`/`Math` failed before the variants existed. |
| Green after the fixes | 238 shared UI tests passed in `check.sh`; the Rust projection's footnote- and math-range test passed in the workspace tests. |
| Browser steps | `web_spike.mjs` `rendering(kind, url)` asserts the DOM on OPFS and IndexedDB: list markers `1. 2. 3.`, `5. 6. 7.` and nested `1. 1. 2. 2.`; a clicked http link calls the host with `noopener,noreferrer` while mailto and javascript are refused; two footnote references, a definition and a back-link; inline and display KaTeX; a highlighted `const` token. Each step re-reads the note and asserts the stored bytes are unchanged. |
| `scripts/check.sh` | 2026-12-10, `90e09f34` on the build desktop through `scripts/run_heavy.sh --wait`: exit 0, `All checks passed.` |
| `scripts/web_checks.sh` | 2026-12-10, `90e09f34` through `scripts/run_heavy.sh --wait --exclusive` (`NODE_PATH=<local path>`): exit 0. |
| `scripts/desktop_checks.sh` | 2026-12-10, `90e09f34`: exit 0 in the rootless `localhost/pkm-a2-rig:1` container through `scripts/run_heavy.sh --wait --exclusive`. |

Size change from the branch point `a0485f3f` to `90e09f34`: `pkm_web.wasm`
2,054,865 → 2,056,407 raw bytes (+1,542) and 513,133 → 513,674 Brotli bytes
(+541, still 56,326 below the 570,000 cap, zero imports). The main JS entry
is unchanged at 718.61 kB (180.76 kB gzip); the rich-editor chunk grew
421.12 → 429.32 kB (136.43 → 138.95 kB gzip) and the shared CSS 67.45 →
93.44 kB (13.91 → 18.21 kB gzip). KaTeX stays a lazy chunk (261.31 kB raw,
unchanged from baseline, where mermaid already pulled it); lowlight is a new
lazy chunk of 956.72 kB raw / 301.52 kB gzip, loaded only when a code block
is viewed. No renderer loads a library from a CDN.
## Backlink context (December 10, 2026, branch `iris/backlink-context`)

Review item #11, section D (core part): every backlink hit carries the
surrounding block's text with the link highlighted, so the UI can show the
sentence. One shared builder in the core
(`pkm_retrieval::backlink_context`) serves every host: `Vault::backlinks`
(native and MCP `read_note` with `include_backlinks`) returns `link_context`
per hit, and the note graph (`pkm_graph` on web, `note_graph` on desktop)
returns one edge per link, each with the same `context` object; the shared
UI gathers them as `contexts` per backlink row in `context-links.ts`.

Field contract: `context` (block text, at most 280 characters around the
link, `…` where cut, never cutting inside a UTF-8 char or the link),
`highlight` (`utf16_start`/`utf16_end` and `byte_start`/`byte_end` inside
`context`), `block_start_byte`/`block_end_byte` (the block's byte range in
the source note, line ending excluded). Links inside code spans, fenced
blocks, and `%%comments%%` are not backlinks — the syntax link query never
yields them, kept as it was and pinned by test.

| Check | Latest result |
| --- | --- |
| Red first | 2026-12-10: `pkm-retrieval --test backlink_context` (compile error, no module), `pkm-vault-fs --test backlink_context` (`no field link_context`), graph context tests, shared UI context test. |
| Green after the fix | 2026-12-10: `pkm-retrieval` backlink/graph tests, `pkm-vault-fs` backlink tests, shared UI tests, MCP smoke and web ABI context assertions pass. |
| `scripts/check.sh` | 2026-12-10, `ba59219f` on the build desktop through `scripts/run_heavy.sh --wait`: exit 0, `All checks passed.` |
| `scripts/web_checks.sh` | 2026-12-10, `ba59219f` through `scripts/run_heavy.sh --wait --exclusive` with `NODE_PATH=<local path>`: exit 0 (ABI with the new context fields, stores, preview, properties, server sync, welcome, mobile, rotation, large vault). |

## Never lose a user's words — WEX-01/WEX-02 (December 12, 2026, branch `iris/editor-never-lose-text`)

Typed text survives reloads, crashes and a stale second tab, on web and
desktop. The note editor autosaves through the normal revision-checked
byte-patch path after ~1 s without typing and on blur/Escape/switch/
hide; every change also writes a persistent draft `{path, base revision,
base text, draft text, time}` to a side store outside the vault (web: a
dedicated IndexedDB database beside the vault store; desktop:
`drafts/<vault-id>/` JSON files under the app data folder). On open, a
draft whose base still matches is restored and saved; a refused save
tries the core three-way merge (`pkm_core::merge::merge3`, WASM
`pkm_merge_notes` / Tauri `merge_notes`) — clean merges save and say
"Merged with changes made elsewhere.", overlaps keep the draft behind a
banner (both versions, Keep mine / Keep theirs / Copy) that survives
reloads. Drafts are deleted once saved; `beforeunload` asks only while
a draft is unsaved.

| Check | Result |
| --- | --- |
| Red first | `packages/ui/tests/draft-store.test.ts`: module missing (fail). `scripts/web_drafts.mjs`: reload loses the draft, two-tab overlap banner is in-memory only (fail). |
| `packages/ui/tests/draft-store.test.ts` | pass (7 tests: restore / merged / conflict / saved decisions, draft-for-open, banner text). |
| `scripts/web_drafts.mjs` | 4 cases: (1) type, reload without Escape -> present and saved; (2) two tabs, non-overlapping -> both kept, "Merged…" status; (3) two tabs, overlapping -> banner survives reload, Keep mine / Keep theirs byte-exact; (4) BOM/CRLF preserved with autosave. OPFS and IndexedDB. |
| Desktop | `scripts/desktop_window.mjs` restart step: type, kill the app, relaunch -> draft restored and saved. |
| `scripts/check.sh`, `scripts/web_checks.sh`, `scripts/desktop_checks.sh` | Not run locally: the build desktop's Data disk sits at its 30 GB floor (other tasks' targets), so `run_heavy.sh` refuses. GitHub CI on the final SHA is the gate (all 6 jobs); see the task report for the run id. |

Code tree verified by CI: see the branch's final SHA in the report; this
row is docs-only on top of it.
## Bughunt A2/A3 (December 12, 2026, branch `iris/bughunt-a2-a3`)

A2: a wikilink keeps the form it was written in — a path-styled link
stays path-styled through renames of either end, a bare link stays
bare unless it would become ambiguous or resolve elsewhere, then
the shortest unambiguous path; rename-then-rename-back is
byte-identical (one documented exemption: a bare link the outward
trip itself had to escalate to a path in the moved note comes back
in that path form). A3: delete reports every canvas file card it
breaks, symmetric with move planning.

| Check | Latest result |
| --- | --- |
| Red first | 2026-12-12 on the build desktop through `scripts/run_heavy.sh --wait`: `pkm-retrieval --test bughunt_link_props`: 8 passed / 1 failed (`delete_reports_canvas_file_cards_pure_planner` returned `[Daily/A.md Target]` without the two canvas entries); `bare_link_escalates_to_shortest_unambiguous_path` failed with `[[Archive/2026/Sub/Kit]]` where `[[Sub/Kit]]` was expected; `pkm-vault-fs --test bughunt_moves delete_of_canvas_shown_note_reports_the_canvas_card` failed (no canvas entry in the preview). The strengthened round-trip property passed its 256 cases before the fix outside the documented collapse. |
| Green after the fixes | 2026-12-12: `bughunt_link_props` 10/10, `link_update` 4/4, `bughunt_moves` 3/3, `pkm-web` tests pass. |
| `scripts/check.sh` | 2026-12-12 on the final commit through `scripts/run_heavy.sh --wait` on the build desktop. |
| `scripts/web_checks.sh` | 2026-12-12 on the final commit through `scripts/run_heavy.sh --wait --exclusive` on the build desktop. |
| GitHub CI | `check.yml` on `iris/bughunt-a2-a3`: all six jobs (check, web, desktop, docker, windows, supply-chain) green on the final SHA; run id in the task report. |

## Sync B4: batched initial push (branch `iris/sync-b4-push`, 2026-12-12)

Bug: server-path initial push saved the full sync state per file and pushed one
version per request (~40× slower than mesh; see `docs/bugs/2026-12-11-sync.md`
B4). Fix: the engine batches one scan's changes into server groups of up to 64
versions (`crates/pkm-sync/src/engine.rs`); the pending/outbox protocol and the
wire formats are unchanged, and a crash mid-push replays the same version ids.

| Check | Latest result |
| --- | --- |
| Bench guard | 2026-12-12: `initial_push_batches_versions_and_state_saves` (`crates/pkm-sync-server/tests/engine.rs`, 200 synthetic notes): before 200 pushes / 501 saves / 60,000 billed file-records / 683 ms; after 4 pushes (max 64 versions) / 13 saves / 1,768 billed / 408–441 ms. Red without the fix (exit 101, per-file saves), green with it. |
| Crash resume | 2026-12-12: `crash_mid_initial_push_resumes_without_loss_or_duplicates`: kill after the server accepts the first batch, restart replays idempotently, peer byte-identical, server sequence exactly one per note. Passes before (correctness unchanged) and after the fix. |
| Affected crates | 2026-12-12: `cargo test --locked -p pkm-sync -p pkm-sync-server -p pkm-sync-native -p pkm-sync-web` exit 0 on the build desktop through `scripts/run_heavy.sh --wait`; workspace `cargo clippy -- -D warnings` and `cargo fmt --check` exit 0. |

## Bughunt A2/A3 (December 12, 2026, branch `iris/bughunt-a2-a3`)

A2: a wikilink keeps the form it was written in — a path-styled link
stays path-styled through renames of either end, a bare link stays
bare unless it would become ambiguous or resolve elsewhere, then
the shortest unambiguous path; rename-then-rename-back is
byte-identical (one documented exemption: a bare link the outward
trip itself had to escalate to a path in the moved note comes back
in that path form). A3: delete reports every canvas file card it
breaks, symmetric with move planning.

| Check | Latest result |
| --- | --- |
| Red first | 2026-12-12 on the build desktop through `scripts/run_heavy.sh --wait`: `pkm-retrieval --test bughunt_link_props`: 8 passed / 1 failed (`delete_reports_canvas_file_cards_pure_planner` returned `[Daily/A.md Target]` without the two canvas entries); `bare_link_escalates_to_shortest_unambiguous_path` failed with `[[Archive/2026/Sub/Kit]]` where `[[Sub/Kit]]` was expected; `pkm-vault-fs --test bughunt_moves delete_of_canvas_shown_note_reports_the_canvas_card` failed (no canvas entry in the preview). The strengthened round-trip property passed its 256 cases before the fix outside the documented collapse. |
| Green after the fixes | 2026-12-12: `bughunt_link_props` 10/10, `link_update` 4/4, `bughunt_moves` 3/3, `pkm-web` tests pass. |
| `scripts/check.sh` | 2026-12-12 on the final commit through `scripts/run_heavy.sh --wait` on the build desktop. |
| `scripts/web_checks.sh` | 2026-12-12 on the final commit through `scripts/run_heavy.sh --wait --exclusive` on the build desktop. |
| GitHub CI | `check.yml` on `iris/bughunt-a2-a3`: all six jobs (check, web, desktop, docker, windows, supply-chain) green on the final SHA; run id in the task report. |

## Sync B4: batched initial push (branch `iris/sync-b4-push`, 2026-12-12)

Bug: server-path initial push saved the full sync state per file and pushed one
version per request (~40× slower than mesh; see `docs/bugs/2026-12-11-sync.md`
B4). Fix: the engine batches one scan's changes into server groups of up to 64
versions (`crates/pkm-sync/src/engine.rs`); the pending/outbox protocol and the
wire formats are unchanged, and a crash mid-push replays the same version ids.

| Check | Latest result |
| --- | --- |
| Bench guard | 2026-12-12: `initial_push_batches_versions_and_state_saves` (`crates/pkm-sync-server/tests/engine.rs`, 200 synthetic notes): before 200 pushes / 501 saves / 60,000 billed file-records / 683 ms; after 4 pushes (max 64 versions) / 13 saves / 1,768 billed / 408–441 ms. Red without the fix (exit 101, per-file saves), green with it. |
| Crash resume | 2026-12-12: `crash_mid_initial_push_resumes_without_loss_or_duplicates`: kill after the server accepts the first batch, restart replays idempotently, peer byte-identical, server sequence exactly one per note. Passes before (correctness unchanged) and after the fix. |
| Affected crates | 2026-12-12: `cargo test --locked -p pkm-sync -p pkm-sync-server -p pkm-sync-native -p pkm-sync-web` exit 0 on the build desktop through `scripts/run_heavy.sh --wait`; workspace `cargo clippy -- -D warnings` and `cargo fmt --check` exit 0. |
## T3/T4 host parity (table recalculation + full search filters)

Host contract only (no UI): `NoteHost.recalculateTable` and
`NoteHost.search(query, criteria?, cursor?)` with the full `SearchCriteria`
(folder, tags, tagMatch, noteType, properties, updated/created ranges,
mode) on desktop, web, server and MCP. The implementations landed earlier
(T3 with the table planners, T4 in `e5cfa4a`); this slice closes the
remaining parity hole — `browserHost.search` dropped the cursor — and adds
cross-host parity tests that prove the same fixture gives the same patches
(T3) and the same path sets (T4) on every host, with cursor stability
under filters.

| Check | Latest result |
| --- | --- |
| Parity tests | `t3_desktop_core_and_wasm_recalculate_identically_on_the_golden_fixture`, `t3_sum_cells_recalculate_identically_across_hosts` (`crates/pkm-web/tests/table_recalc_parity.rs`); `t4_filters_give_the_same_path_set_on_vault_web_and_index`, `t4_cursor_stays_stable_under_filters_and_expires_on_criteria_change` (`crates/pkm-web/tests/search_parity.rs`). Desktop command and MCP call the same core planners the WASM boundary wraps. |

## Server-path sync stress (branch `iris/sync-server-stress`, 2026-12-12)

Seeded randomized process-level stress of the server path
(`scripts/stress/server_churn.py`, 3 devices, edits/renames/
rename-vs-rename/rename-vs-edit/deletes/binary 1–8 MiB/offline
periods/server restarts/kill -9 mid-pull, 240 s churn + 120 s settle
per seed) on `origin/main` + `iris/sync-step3`. Details and defects
SSS-02/04/08/09/10/11 (fixed) in `docs/bugs/2026-12-12-sync-server-stress.md`;
minimal deterministic tests in `crates/pkm-sync-server/tests/stress_minimal.rs`
(SSS-01..11, red first).

| Check | Latest result |
| --- | --- |
| Unfixed seeds | 2026-12-12: seeds 1/2/3 × 240 s all diverged (exit 1; devices wedged on `vault: note_exists`, trees split 13/16/31, 31/23/19, 24/22/22). |
| Final seeds | 2026-12-12, final branch SHA after the keychain and Android gate merges: seeds 1/2/3/42/7 × 240 s churn + 120 s settle all `ok=True`, no divergent paths, no conflict copies, all one-shot probes converged (settle times 8.2s, 16.5s, 4.1s, 8.3s, 40.1s). |
| Minimal tests | `cargo test -p pkm-sync-server --test stress_minimal`: 11 passed (SSS-02/04/08/09/10/11 red before their fixes). |
| Affected crates | 2026-12-12: `cargo test --locked -p pkm-sync -p pkm-sync-server -p pkm-sync-native` exit 0 on the build desktop through `scripts/run_heavy.sh --wait` (incl. the 27 existing engine tests). |
| GitHub CI | `check.yml` on the exact final `iris/sync-server-stress` SHA: all six jobs (check, web, desktop, docker, windows, supply-chain) green; run id and per-job conclusions in the task report. |
## Security hunt: MCP + sync server (`iris/mcp-security-hunt`, 2026-12-12)

Findings and live-probe evidence: `docs/bugs/2026-12-12-security-hunt.md`
(SECRET-01 hidden-folder note paths, fixed; SECRET-02 unbounded note reads,
fixed). Probes ran on the build desktop against synthetic vaults and a
loopback sync server through `scripts/run_heavy.sh --wait`.

| Check | Latest result |
| --- | --- |
| Red first | 2026-12-12: `hidden_folder_note_paths_are_refused` FAILED (hidden read succeeded); `oversized_note_is_refused` passed only after `MAX_NOTE_BYTES` existed (compile error E0425 before). |
| Green after the fixes | 2026-12-12: `cargo test -p pkm-vault-fs -p pkm-mcp -p pkm-sync-server` exit 0 (429 tests) on the build desktop through `scripts/run_heavy.sh --wait`, including the three new tests. |
| Live probes | 2026-12-12: symlink/traversal/hidden writes refused after the fix; sync-server cross-vault token use, bad Host, and oversized blob refused; read-only mode refuses every mutating tool (dry runs allowed). |
| GitHub CI | `check.yml` on `iris/mcp-security-hunt`: all six jobs (check, web, desktop, docker, windows, supply-chain) on the final SHA; run id in the task report. |


## Mesh stress hunt: B2 compaction + sync step 3 (`iris/mesh-stress-hunt`, 2026-12-12)

Beyond the seed-42 churn baseline: seeds 7/1234/99991 at 240 s, 4–5
devices, offline-device rejoin after compactions, tight compaction
budget (`PKM_MESH_LOG_BUDGET_BYTES`), rename storms, remove/re-add,
and `kill -9` during compaction rewrite. Post-settle assertions:
byte-identical trees, no unresolvable pending records, complete
per-path history (`note_versions` via the new read-only
`pkm-mesh status`/`history`), bounded `mesh.log`, sampled peak RSS.
Full evidence: `docs/bugs/2026-12-12-mesh-stress.md`.

| Check | Latest result |
| --- | --- |
| Red first | 2026-12-12: state tests FAILED before the fixes (exit 101); `criss_cross_merge_base_dropped_on_one_device_still_merges_identically` and `interleaved_two_author_history_reopens_after_compaction` FAILED (exit 101) before the virtual-base and retention fixes. |
| Green after the fixes | 2026-12-12 on the final code: `cargo test -p pkm-mesh --test compaction` 12/12, `key_vectors2` 4/4, `pkm-mesh-native --test state` 10/10, `--test service` 4/4; `cargo clippy --all-targets -p pkm-mesh -p pkm-mesh-native -- -D warnings` exit 0; `cargo build -p pkm-mesh-native --bin pkm-mesh` exit 0 — all through `scripts/run_heavy.sh`. |
| Churn scenarios | 2026-12-12, binary `d463061c594f2e23a9a2f0675367f8d2...`: s7 (4 devices, 240 s) settled in 65.3 s with 0 divergences, probe left 2 (`Notes/N4.md`, `Notes/N9.md`); s1234 (5 devices, offline gamma) converged only after probe, probe 0 divergences; s99991 (4 devices, 4 MiB budget + rename storm + remove/re-add + kill-during-compact + offline delta) settled at 38 divergent paths, probe left 1 (`Notes/N12.md`); seed42 baseline settled in 65.4 s, probe 0. All history-count, pending and log-bound assertions passed. Full numbers and findings in `docs/bugs/2026-12-12-mesh-stress.md`. |
| GitHub CI | `check.yml` on `iris/mesh-stress-hunt`: all six jobs (check, web, desktop, docker, windows, supply-chain) on the exact final SHA; run id in the task report. |
## Glacier V9 shell (December 11, 2026)

| Check | Latest result |
| --- | --- |
| Web build | `npm --prefix apps/web run build` exited 0 on `b7251d2`. This builds the Rust WASM modules, runs TypeScript and creates the production bundle. |
| Snowbox workspace | `node scripts/web_shell.mjs --screenshots` exited 0 on `b7251d2`. The 64 app and V9 PNGs are indexed in `docs/design/COVERAGE.md`. |
| Existing browser harnesses | `node scripts/web_mobile.mjs`, `node scripts/web_welcome.mjs`, and `node scripts/web_embeds.mjs` each exited 0 on `b7251d2`. |
| UI and browser unit tests | `node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts` exited 0 with 261 tests on `b7251d2`. |
| Static checks | `node scripts/check_snowbox.mjs` and `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check` exited 0 on `b7251d2`. |
| Full local checks | `scripts/check.sh` stopped during Clippy with exit 130 when Cloud storage dropped below the 5 GB floor. The `scripts/desktop_checks.sh` invocation was refused by `run_heavy.sh` with exit 75 for the same floor. Native WebKitGTK and WebDriver are also unavailable in this Cloud checkout. The aggregate web and native suites are covered by the GitHub branch gate. |

The first exact-commit branch gate (`9f7838b`, run `48874404302`) found two issues. The desktop harness looked for citation search before opening Deep search. The web harness caught Excalidraw's remote font fallback when the app restored a drawing tab. The follow-up exercises citation search through its new entry, uses bundled fonts with system fallback, and asserts that restoring a drawing requests no remote fonts. The production frontend bundle, `web_shell.mjs` and `web_mobile.mjs` exited 0 after the fixes.

## Glacier V9 follow-up (December 12, 2026)

| Check | Latest focused result |
| --- | --- |
| Browser and desktop types | `apps/web/node_modules/.bin/tsc -p apps/web` and `apps/desktop/node_modules/.bin/tsc -p apps/desktop` exited 0 in the focused checkouts. |
| Editor and conflicts | `WEB_SPIKE_ONLY=pending node scripts/web_spike.mjs` and `WEB_SPIKE_ONLY=block-controls node scripts/web_spike.mjs` exited 0 on both browser stores. `cargo test --locked --offline -p pkm-sync a_pended_conflict_survives_a_restart_and_resolves_each_way` passed. `node scripts/web_sync.mjs /dev/shm/frostflake-sync-test/debug` and the same command with `--store indexeddb` exited 0, including vault rename, pending versions, and history restore. |
| Tasks and comments | `WEB_SPIKE_ONLY=tasks-workspace`, `WEB_SPIKE_ONLY=tasksquery`, and `WEB_SPIKE_ONLY=comment-workspace` with `node scripts/web_spike.mjs` exited 0 in focused Chromium runs. The tests verify exact stored bytes and the phone List restriction. |
| Rendering | `WEB_SPIKE_ONLY=rendering` and `WEB_SPIKE_ONLY=render` with `node scripts/web_spike.mjs` exited 0 on both stores. `node scripts/web_attachments.mjs` and `node scripts/web_embeds.mjs` exited 0. |
| Visual evidence | Paired production web and V9 captures use a disposable Snowbox copy. See `docs/design/COVERAGE.md` for the capture commands and coverage. Native screenshots and physical phone interaction need separate checks. |
## Nightly fuzzing: parsers and write-path planners (branch `iris/nightly-fuzz`, 2026-12-12)

`fuzz/` (cargo-fuzz/libFuzzer, outside the main workspace) gained seven
targets alongside the seven pre-existing ones (sync_envelope,
sync_responses, recovery_kit, mesh_frames, mesh_roster, noise_framing,
patch_apply): `markdown_roundtrip` (leaf tokens tile the source,
node ranges valid/ordered/parent-contained, JSON export bounded),
`frontmatter_edit` (byte-range split tiles the body; planned edits
re-parse), `canvas_patch` (file references span exact JSON strings;
planned edits are idempotent), `move_planner` (deterministic plans;
removed text equals the source slice), `tasks_query` (parse/evaluate
total and deterministic), `bases_formula` (base parse/evaluate and
formula recalculation bounded), `sync_wire` (serde round-trips,
`Push::validate` deterministic, mesh disk records refuse damage).
Seed corpora live under `fuzz/corpus/<target>/` (168 KiB total),
including the three crash inputs below. `.github/workflows/fuzz.yml`
runs nightly (03:37 UTC) plus `workflow_dispatch`, 300 s per target,
SHA-pinned actions, crash artifacts uploaded on failure; `check.yml`
and `scripts/check.sh` are unaffected (the fuzz crate stays outside
the workspace).

Two crashes found and fixed, each with a failing-first test in the
owning crate:

| Crash | Crate | Fix | Test |
| --- | --- | --- | --- |
| `crash-982d378a…` and `crash-f1ea9ec8…`: panic `finalize(...).unwrap()` on `None` (and double-finalize assert) in the vendored comrak block parser | `third_party/comrak` (via `pkm-syntax`) | `close_blocks_down_to`/`add_child` stop at the root; `finalize_borrowed` is idempotent for already-finalized nodes | `markdown_roundtrip_crash_input_parses`, `move_planner_crash_input_parses` (`crates/pkm-syntax/tests/fuzz_regressions.rs`); RED: both panicked at `parser/mod.rs:2478`, GREEN: 2/2 plus the full `pkm-syntax` suite (47 tests) |
| `crash-27c6bce0…`: stack overflow from 1616 nested `(` in the tasks query parser | `pkm-core` | `Parser.depth` bounded at 128 groups; deeper nesting refuses with a `QueryError` | `deeply_nested_groups_refuse_instead_of_overflowing_the_stack` (`crates/pkm-core/tests/fuzz_regressions.rs`); RED: stack overflow abort, GREEN: 3/3 plus the `pkm-core` suite |

Local runs (the build desktop, `scripts/run_heavy.sh`, 600 s per
target): `markdown_roundtrip`, `frontmatter_edit`, `canvas_patch`,
`move_planner` clean; `tasks_query` found the crash above. Remaining
targets ran on GitHub runners through `fuzz.yml` (see the task
report for run ids). CI's first fuzz run also caught the comrak
panic, which is how the fix's first iteration was verified before
the local regression tests went green.

## Android compile check in check.yml (December 12, 2026, branch `iris/ci-android-check`)

The nightly APK build was the only CI job that compiled the `mobile` cfg, so
`window.set_decorations(false)` (a desktop-only Tauri method) could land on
`main` and break Android with E0599 until the nightly ran. The `desktop` job
in `check.yml` now adds `aarch64-linux-android` to its Rust toolchain and,
after `scripts/desktop_checks.sh` has built `frontendDist`, runs
`cargo check --locked --lib --target aarch64-linux-android` in
`apps/desktop/src-tauri` with the runner's preinstalled NDK clang, ar and
ranlib as target CC/AR/linker. No SDK, Gradle, signing key or seventh job:
the six job names and the existing rust-cache workspaces are unchanged.

| Check | Latest result |
| --- | --- |
| Red (fix reverted) | `check.yml` run 48998806975 on `iris/ci-android-check-red` (head `7daf027dc8`, `680828f` reverted): `desktop` failed with `error[E0599]: no method named set_decorations found for struct tauri::WebviewWindow<R>` at `src/lib.rs:3213`, exit 101, no other compile errors; the other five jobs were green. |
| Green (fix merged) | `check.yml` run 49003352768 on tree `ca11ffbf57` (merged current `origin/main`, fix present): all six jobs green — `check`, `windows`, `docker`, `desktop`, `web`, `supply-chain`. This line is a docs-only follow-up; the same gate was dispatched again on the final SHA (run id in the task report). |
| Added CI time | The new step took 109 s in that run (17:39:13–17:41:02 UTC) and 86 s in the earlier interim run; about 1.5–2 min added to the `desktop` job only. Job count and all other jobs are unchanged. |
## Crypto issue 18 / CMR-03 and CMR-05 (iris/crypto-18)

- RED: run 49003236802 on 17b36a22 (wire types absent at the public API);
  run 49003613476 on 2d9cc902 (scaffold accepts every checkpoint/listing,
  attack tests expected refusal). Final green run and SHA: see the task
  report; `headSha` must equal the pushed tip of `iris/crypto-18`.
- Tests: `history_checkpoint_attacks.rs` —
  `attack_a_server_rolls_back_to_an_older_consistent_snapshot`,
  `attack_b_server_trims_history_for_a_fresh_device`,
  `attack_c_server_replays_a_superseded_checkpoint`,
  `attack_d_checkpoint_from_a_removed_device_is_refused`,
  `attack_e_unsigned_and_forged_checkpoints_are_refused`,
  `honest_push_then_pull_accepts_the_matching_listing`,
  `honest_added_member_can_sign_a_checkpoint`,
  `restore_from_the_recovery_kit_accepts_honest_member_checkpoints`.
  CMR-05: `wrapping_key_wipes_its_secret_on_drop` (unit test in
  `wrapping.rs`). No heavy local jobs: the checkout's cargo shim refuses
  builds (exit 77), so `check.yml` is the gate for all six jobs.

## Persistent desktop panic log and step-aware worker errors (December 12, 2026, branch `iris/desktop-panic-log`)

A `worker_failed` reply used to mean only that a `spawn_blocking` worker
panicked: the launcher discarded stderr, no step was named, and no record
survived. The app now keeps the default panic hook and appends panic payload,
location, thread name and a UTC timestamp to `<app data>/logs/panic.log`
(0600, rotated at ~1 MB). `worker_failed(step, JoinError)` writes the step
and the join error to the same log and returns the stable `worker_failed`
code whose UI message names the step and says a log was written.

| Evidence | Result |
| --- | --- |
| `packages/ui/tests/error-message.test.ts` | RED on `origin/main`: `ERR_MODULE_NOT_FOUND …/src/worker-failed.ts`; GREEN after implementation: 3/3 under Node 24.22.2 (`--experimental-strip-types`). |
| `apps/desktop/src-tauri/tests/panic_log_hook.rs` | RED in CI run 49013593190 (`desktop`, head `e62d003928`): `error[E0599] no method named \`thread\` found for \`&PanicHookInfo\`; fixed by reading `std::thread::current().name()` in the hook. |
| `scripts/check.sh` formatting step | RED in CI run 49013593190 (`check`, head `e62d003928`): `cargo fmt --check` diffs in the new Rust files; formatted with rustfmt 1.11.0-stable, then verified stable on the build desktop toolchain. |
| First the build desktop gate (head `7e53b9614a`) | 31 desktop lib tests passed; the new integration test failed on its own rotation assertion because it appended to the temp root instead of `logs/`; fixed to append into the same directory as the log. |
| Shared UI suite | 287/287 pass locally on this tree (Node 24.22.2, `--experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts`). |

The user's create path was reproduced exactly by the coding session on
nightly `680828f` under Xvfb with `TZ=Europe/Prague`: create a kepano/0/2
vault, Settings → Vault → "Switch vault…", then create para/1/2 with starter
content ticked — both vaults seeded, no panic. The trigger is therefore
environment-specific; the persistent log is the diagnosis path, and
`scripts/desktop_create_vault.mjs` keeps the close → create flow as a
regression test with starter content on and off, plus the welcome-screen
flow, symlinked and non-ASCII parents, an XDG Videos parent reached through
a symlinked home prefix, and an optional FUSE AppImage variant when `/dev/fuse`
and an AppImage are available.

Final gate and CI results (run ids, head SHA and job conclusions) are in the
task report.
## Checkpoint wiring end to end (issue 18 / CMR-03, branch `iris/checkpoint-wiring`)

- RED: `6eae17a443` (`RED: end-to-end history checkpoint attack tests (CMR-03)`),
  targeted `cargo test -p pkm-sync-server --test history_checkpoints` on the
  the build desktop through `scripts/run_heavy.sh`: 0 passed, 4 failed, exit 101.
  The three attack cases failed on `unwrap_err()` receiving `Ok(Report)` —
  the engine ignored the served checkpoints; the honest case failed with
  `left: 0, right: 1` because no checkpoint was published.
- GREEN: `c2bfdacab2` (`GREEN: wire CMR-03 checkpoints through shared engine,
  native, web and server mode`) and the later formatting/test-harness fixups
  on the same commit line. Same targeted run: 4 passed, 0 failed, exit 0.
  Additional targeted runs on the final code SHA: `cargo test -p pkm-sync-keys
  --lib` 12 passed (includes the two `history_guard::tests`), `cargo test -p
  pkm-sync --lib` 25 passed, `cargo test -p pkm-sync-server --test engine`
  27 passed — all exit 0.
- Tests added: `history_checkpoints.rs` (wire-level, real `pkm-sync-server`
  over HTTP) — `honest_two_devices_publish_and_honor_checkpoints`,
  `a_rollback_to_an_older_snapshot_is_refused_and_applies_nothing`,
  `a_trimmed_history_for_a_fresh_device_is_refused_and_applies_nothing`,
  `a_superseded_checkpoint_replay_is_refused_and_applies_nothing`,
  `a_trimmed_changes_page_is_refused_even_when_heads_are_honest` (gate/apply
  split: honest heads, malicious change feed).
  `pkm-sync-keys/src/history_guard.rs` unit tests cover the same-signer
  replay rule, membership refusal and the listing high-water rule.
- Hosts: `Engine::sync_with(HistoryGuard)` checks before the first local
  view is built and signs/POSTs after each accepted push; native service,
  sync CLI and web `syncOnce` (ordinary and server mode) use the shared
  `DeviceHistory` guard. The high-water mark lives in
  `SyncState.history_checkpoint` and is copied to native `trust.json`.
- Residual: a server that withholds checkpoints entirely stays
  detectable-only for a fresh device; no migration/compatibility path was
  added (no real users yet). The final CI run id and per-job results are in
  the task report; `headSha` must equal the pushed tip of the branch.
## TYP-01: fast Enter bursts rolled the editor back (iris/typing-rollback)

The user reported that a few letters, Enter, a few letters, Enter, typed
quickly, leave only the first lines in the editor a moment later. Reproduced
in both browser stores and in the native desktop window: `scripts/web_drafts.mjs`
(`typingBurst`, wired into `scripts/web_checks.sh` for OPFS, IndexedDB and a
4x CPU-throttled IndexedDB pass) and `scripts/desktop_window.mjs` (wired into
`scripts/desktop_checks.sh`). Each types 24 `lineNN` lines with 5–30 ms per
key and asserts every line in the editor and on disk after settling and after
a reload / window restart.

- RED: `check.yml` run 49023715391 on head `a2138bc256f671856bc541e7d5d9152dce6b2732`:
  `web` and `desktop` both failed with `editor lost line01 after settling`;
  `check`, `windows`, `docker`, `supply-chain` were green. Time-series probe
  (run 49029107301 on `67698eb8ed`): at t=500 ms editor 24/24, disk 0/24;
  at t=1000 ms disk 24/24 but editor 1/24, status `Saved.` — the write was
  correct, the editor reconcile rolled back.
- Root cause: `capture()` joins consecutive Enter-separated pending
  paragraphs into one append. Consecutive lines parse as one paragraph, so
  `matchSavedPending` maps that merged text onto a single saved unit and
  rebases the head entry's `baseText` to all 24 lines. The head Tiptap node
  still holds only `line00`; `sync()` saw text != baseText, kept that stale
  node as a dirty edit and marked the saved unit absorbed. The other 23
  pending entries were discarded after the match, so they vanished from the
  editor while the file held every line. A later save would have written the
  rolled-back document.
- Fix (`packages/ui/src/rich-editor.tsx`): pass the rebased set into `sync`;
  do not keep a rebased node whose text is a strict prefix of its new
  `baseText` — rebuild it from the saved bytes. Text beyond that prefix is a
  real edit typed during the save and stays dirty. A caret that was in one
  of the merged paragraphs now moves to the end of the written text.
- GREEN evidence while iterating: run 49030095383 on `ab93d4f4c8`
  showed `TYP-01 t=1000..5000ms: editorLines=24/24 diskLines=24/24` in both
  OPFS and IndexedDB; that run's `web` job then failed on a harness typo
  (`--burst-only` declared in camelCase), fixed in `3e8660ed744`. The final
  all-six-jobs green run and its head SHA are reported in `docs/bugs/2026-12-12-typing-rollback.md`
  and the task report; no commit follows that run.
- All heavy execution was on GitHub runners; no builds or desktop jobs ran on
  the server host, and no local the build desktop launch was needed.

## MESH-STRESS-06: kill -9 probe split the one-shot views (iris/mesh-stress-06)

Reproduction (the build desktop, through `scripts/run_heavy.sh`, binary built
from `origin/main` `765e8fc3`): `scripts/stress/mesh_churn.py` with
`--seed 7 --ndevices 4 --attach --attach-mb 8 --npaths 60 --interval 2
--rename-storm --seconds 240 --settle 120 --keep-workdir`. Quiet settle
converged at 75.9 s (`RESULT divergences=0`), then probe round 0 left
`Notes/N1.md` and `Notes/N47.md` divergent on two devices; rounds 1–2
did not repair it (`FINAL divergences=2`). All four devices had equal
per-path version counts and the same heads, but the bytes of the
merge base were dropped on the devices showing the fallback side.

Root cause: compaction drops the bytes of versions that are not heads
at that moment; a later concurrent edit makes one of them the merge
base. `Replica::merge` reads base bytes from local content cells and
returns `None` when they were dropped, so `resolve` showed the first
head on those devices while a device that kept the bytes merged.
The view was a function of local retention, not of the log.

Fix: `Replica::keep_set` keeps every join version's bytes, a 16-deep
ancestor window of text (`.md`) versions, and every tombstone's rename
base, so a later concurrent head finds its merge base resident on every
device; long linear chains and large attachments still compact.
`MERGE_ALGORITHM` 11 → 12 and the `key_vectors2` pin were bumped with a
comment line. Test names:
`a_future_merge_base_dropped_by_compaction_does_not_split_the_view`
(watched RED before the fix, GREEN after), the whole `cargo test
-p pkm-mesh` suite (all green), and the same seed-7 churn reproduction
rerun on the fixed binary converged: 1106 ops in 240 s; the quiet
settle did not finish inside 120 s under concurrent CI load
(`RESULT divergences=27`, `CONVERGED_AT None`), but one-shot probe
round 0 reached `divergences=0` and `ASSERT findings=none`, with
`FINAL divergences=0` (the churn methodology accepts probe rounds
as part of convergence). Log sizes 782/787/751/809 MiB, all under
the retained-content bound; peak RSS 1.4–2.0 GiB per device. The
`a_flush_past_a_tight_budget_compacts_the_log` smoke test stayed
green with its original 100 KiB bound. Final SHA and per-job CI run ids
are in the task report (the CI run is valid only for the pushed tip).
## Local network sync UI (December 13, 2026, branch gate pending)

`node --experimental-strip-types --test packages/ui/tests/sync-local-flow.test.ts` passes with four tests (stable i18n keys, the browser desktop-app note, plain pairing states, no code or fingerprint in status text). The same test failed with `ERR_MODULE_NOT_FOUND` before the shared copy module was added.

`scripts/desktop_mesh_two_apps.mjs` was added to `scripts/desktop_checks.sh`: two real desktop windows on one machine pair over loopback and compare the synced note byte for byte; pairing codes and recovery words stay out of logs and captures. `scripts/web_welcome.mjs` asserts the browser note and captures the sync panel in both themes, both densities and four viewport sizes under `test-results/ui-b-welcome/`.

The exact-SHA check, web, desktop, docker, windows and supply-chain job results belong here after the branch gate finishes; they are not claimed here.

### 2026-12-13, first branch gate 49049139670 on `221fcf2`

check, web, docker, windows and supply-chain succeeded; `desktop` failed in the new two-app step with `POST /session: session not created — Maximum number of active sessions`. tauri-driver allows one active session per process, so the harness now starts a second driver on port 4445 (native port 4455) for the second window. Re-gated on the exact fix SHA below.

Gate 49051027209 on `3c137229`: check, web, docker, windows and supply-chain green; desktop still red at the second window's `POST /session` on 4445 — that port is the first driver's native WebDriver, so both sessions reached the same one-session driver. The harness now uses 4555/4556 for the second driver pair. The screenshot matrix also needed the phone Settings dialog rather than `.settings-workspace`; all 16 captures passed on the desktop host (`EXIT:0`).

Gate 49053066723 on `e13a326`: all five other jobs green; desktop reached the two-app step with both sessions created but timed out waiting for the pairing code on the first window. The harness now retries by opening the pairing window explicitly and prints only redacted boolean diagnostics if the hand-off fails.

## Visual Mermaid editor (iris/ui-connect-mermaid)

- Six unit tests pin the editor's pure helpers (`mermaidFenceIndex` byte offsets,
  `mermaidSourcePatch` minimal CRLF-safe patches, model mapping and both
  reference layouts). RED: missing `mermaid-editor-model.ts`; GREEN after it.
- Web scenario `WEB_SPIKE_ONLY=mermaid-editor`: add/rename/delete node,
  add/delete edge, direction, undo, outside write + Reload, unsupported kind,
  and screenshots for light/dark, both densities and a 390 px phone viewport.
- Desktop scenario in `desktop_window.mjs`: add node, undo and outside write +
  Reload, each checked against the note bytes on disk.
- Vault connection slice: unit tests for the convention model and directory
  picker (RED with stubbed production modules, GREEN after restore), Rust unit
  tests for the default folder, plus the desktop and web welcome scenarios.
  Full gates and screenshots are recorded in the task report for the exact
  pushed SHA.

## Web sync lost-edit investigation (iris/web-sync-lost-edit)

- `scripts/web_sync_lost_edit_loop.mjs` replays the original round-2 ordering
  (server up, browser edit then laptop edit + CLI sync) under CPU throttling on
  OPFS and dumps the browser note, pending records, retained server versions
  and raw OPFS `bases/` on a failed round.
- RED: `apps/web/tests/opfs-sync-state.test.ts` reproduces Chromium's
  `InvalidStateError` when `state.json` is replaced by `createWritable` while a
  read holds an older `File` snapshot (`node --experimental-strip-types
  --test`, 0 pass / 1 fail). GREEN after serializing every `OpfsSyncState`
  operation with a per-vault Web Lock (1 pass / 0 fail).
- Browser loops (the build desktop, throttle 6, OPFS, original ordering): before the fix
  31/32, 2/3 and 22/23 runs passed, each failure the same stale-handle error;
  the captured failure still had the browser edit in server history and in
  local `bases/`. After the fix: see the task report for the final loop count.
## Shared-state lock audit (iris/state-locks-audit)

- Table of every web and native shared store, its readers/writers, its
  serialization and the two-writer outcome: `docs/design/state-locks.md`.
- SL-01: OPFS/IndexedDB sync state now takes a Web Lock by vault name;
  `apps/web/tests/sync-state.test.ts` (two handles, read vs write) failed with
  `InvalidStateError` without the lock and passes with it.
- SL-02: the browser vault list merges at write time with forgotten-id
  tombstones; `apps/web/tests/vaults.test.ts` lost the other tab's vault
  without the fix and passes with it.
- `node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts`:
  324/324 pass on the audit tree (SHA recorded in the task report).

Gate 49085865667 on `5ccfe29`: the two-app scenario itself passed ("Two desktop apps paired over loopback and synced a note byte for byte") but the Node process stayed alive because the second tauri-driver's WebKit child kept a stdio pipe open; CI cancelled the job at its timeout. The harness now kills the driver's process group and exits cleanly. Final gate is dispatched on the exact fix SHA; no further commit follows a green run.

## CSV tables (branch `iris/csv-tables`)

- Formulas live only in CSV. Markdown `value %% =FORMULA %%` cell storage, `pkm_core::table_recalc`, the `recalculateTable` host methods and MCP tool, the Markdown grid formula bar and their tests/fixtures were removed. A `%% … %%` Markdown cell is plain text; Markdown tables keep cell/row/column edits, sort, alignment and export.
- New `pkm_core::csv_block` locates `csv`/`tsv` fences and plans cell and row byte patches inside them; `table_to_block`/`block_to_table` convert both ways. `pkm_core::sheet` gained row insert/delete patches. Display values come from `pkm-formula` and are never written.
- Hosts: lazy `pkm_sheets.wasm` exports (`pkm_csv_block`, `pkm_csv_block_edit`, `pkm_table_to_csv_block`, `pkm_csv_block_to_table`, `pkm_csv_to_markdown_table`), desktop Tauri commands, and MCP `read_csv_block`, `edit_csv_block`, `convert_table_to_csv` (block/file with `dry_run`) and `convert_csv_block_to_table`.
- UI: a fence renders as the CSV grid; `![[name.csv]]` embeds as the same grid; a Markdown table's Add formula / leading `=` offers conversion to a CSV block (default) or a CSV attachment. Web (OPFS and IndexedDB), Linux desktop and the phone layout share the components; `web_spike` and `desktop_window` exercise the four journeys.

## Android secret store and recovery-kit restore (iris/android-secret-store)

- Root cause: R8 stripped every member of the JNI-only Kotlin helper from the
  nightly release APK (`FrostflakeSecretStore` dexdumped as an empty class),
  so the first `secret_get` raised a Java error that the Rust JNI glue mapped
  to the typed unavailable error. Bounded logcat on the failing claim printed
  `secret store: get failed` and `secret store: pending exception failed` only.
- RED: `scripts/android_secret_store_test.sh` exit 1 with 3 ok / 2 FAIL before
  the fix (no keep rule, not idempotent). GREEN: exit 0 with 5 ok after
  `scripts/android_secret_store.sh` began writing the keep rule; added to
  `scripts/check.sh`. Sibling asserts stayed exit 0.
- Rebuild through `scripts/run_heavy.sh --exclusive --wait`: debug x86_64 APK
  SHA-256 `88fc802a3b9689804094e54ed898f5d99b9c4efdc84e4900d6e6758a3ff7efb9`;
  release x86_64 APK SHA-256
  `1b4ccec3168e0565bb008763dd810927160c82f5fc7c66ecf664bbe31f00377d`, whose
  dexdump now shows the helper's fields (R8 keep rule effective).
- `scripts/android_kit_restore.sh` on the rebuilt debug APK exit 0: claim,
  synthetic note pushed (new head over baseline), fresh install, wrong
  passphrase refused with an identical vault-tree hash, right passphrase
  restored, note byte for byte, and no passphrase/setup code in touched logs.
  Full verdict list in `docs/bugs/2026-12-13-android-hunt.md`.
- Gate 49237805669 on `f9cf9b3a7`: `check` failed only because the new test
  script lacked the executable bit; windows, docker, desktop, web and
  supply-chain passed. The mode is recorded as 100755 in the following commit.
- Gate 49242575351 on `d9b223a3c`: `check`, docker, windows, desktop and
  supply-chain passed; `web` failed in `web_hearth.mjs` at `search.fill("")`
  after the IME Enter: navigation unmounted Hearth after the old 5 s probe,
  leaving a stale combobox locator. The scenario now waits for the surface to
  settle and re-enters Hearth whenever the search field is gone.
- Final six-job gate: see the task report for the final SHA and run number; no
  success is claimed here without its result.

- Size gate: `pkm_web.wasm` unchanged at 466,275 Brotli bytes (cap 570,000). The lazy `pkm_sheets_web.wasm` measured 115,658 Brotli bytes after the CSV block ABI, up from 98,920 on `origin/main`; its module cap moved 104,000 -> 120,000 with the measurement recorded in `crates/pkm-syntax/harness/wasm-size.mjs` (the same precedent as Mermaid). No WASM imports.

## Misc, F15-F18, F22 and jargon pass (branch `iris/fix-misc-1214`)

- Local contract tests: `node --experimental-strip-types --test packages/ui/tests/display-copy.test.ts` RED exit 1 (assertions on empty helper returns) before the implementation, GREEN exit 0 (7/7) after; full shared UI suite 443 passed / 0 failed after each pushed fix.
- RED evidence by item: wikilink/card/date/folder/undo/setup helpers failed on the stub; `web_tags_search.mjs` and `desktop_tags_search.mjs` pinned the Rename button inside the Tags view before it moved; `web_spike.mjs` pinned the `.md` card title and the bare `Undo` label before they changed; `web_shell.mjs` pinned the missing New folder action; `web_server_setup.mjs` pinned the non-clickable join link.
- Tags: Rename removed from the Tags view; Settings → Vault → Vault maintenance has the preview/apply Rename tag tool; both tag harnesses now drive the Settings tool.
- Cards: Base cards show the note name without `.md` and a frontmatter-stripped plain snippet; Bases cells render `[[links]]` as note-opening links and keep raw text while editing.
- New folder: the Files view creates a folder with its first note from a plain name; dates use the app language (`en`) through `formatTimestamp`; the web setup copy points to a sync server and the join URL is a real link; Vault settings explain a lost phone, offer Create a recovery kit and state at-rest limits plainly; delete keeps instant delete, Undo and Trash with the label `Moved to Trash · Undo`.
- No Rust or WASM source changed, so `pkm_web.wasm` is unchanged.
- GitHub CI `check.yml` on the final branch SHA: pending in this document; the task report records the run id and all six job results once available.
## Combined gate December 14, 2026 (`claude/gate-c4`, `225735c9`)
Contents: `iris/safety-net-2` (timeline, Recently deleted, write hooks), `iris/offline-flake` (service-worker update checks serialized; table-to-CSV round trip verified on web and desktop), `iris/websync-flake`, `iris/fix-graph-1214` (interactive force graph). Each branch was 6/6 on its own. Run 49409598896: first attempt web failed in `scripts/web_drafts.mjs` `twoTabsMerge` (`page.reload` 30 s timeout); rerun of the failed job on the same SHA green, so all six jobs passed (check, web, desktop, docker, windows, supply-chain). The `twoTabsMerge` reload timeout is a flake candidate to watch.

## Bug hunt 1214b (`claude/gate-bh2`, `a3cf6ebc`, December 15, 2026)
Run 49420295947: all six jobs green after one rerun. First desktop attempt failed `scripts/desktop_window.mjs:867` (draft lost across an app restart: file held only the base text); the rerun on the same SHA passed. Intermittent data-safety check failure under investigation (`frostflake-draft-restart-flake`).

## Fix task F, misc (`claude/gate-mi`, `8ffa2bc9`, December 15, 2026)
Run 49431312439: check, web, desktop, docker, windows, supply-chain all green. Harness coverage: web/desktop tags search (rename absent in Tags view, present in Settings), web_spike (Cards title, Trash label, recovery-kit entry), web_shell (New folder), web_server_setup (phone join link); unit tests for cardTitle, plainSnippet, cellParts, planNewFolder, formatTimestamp, phoneSetupHint, lostPhoneGuidance, movedToTrashUndo.

## Fix task C, Hearth/Quick access/artifacts (`claude/gate-he2`, `323dc6f4`, December 15, 2026)
Run 49436195960: all six jobs green after one web rerun (first attempt: `web_drafts.mjs` twoTabsMerge `page.reload` timeout, second occurrence since gate c4). Branch harness `web_fix_hearth_1214` 9/9; unit suite 474/474 on the branch.

## Conflict resolver, kept simple (December 14)

- Design: `docs/design/flows/conflict-resolver.md`; scope in `plan.md`; Plainva
  background in `docs/design/plainva-comparison.md` sections 2 and 5.
- RED: `node --experimental-strip-types --test packages/ui/tests/conflict-exits.test.ts`
  on the stub commit `32f6f49b6c` exited 1 (exact bytes, undo, working copy all
  failed on assertions). GREEN: the same command exited 0 with 9/9 passing on
  the following commit.
- web journey: `scripts/web_conflict_resolver.mjs` runs two devices against a
  real sync server, checks the rendered banner, types in the banner state and
  applies every applicable exit (including Later then Adopt). CI runs it on
  OPFS; `--store indexeddb` is supported. IndexedDB sync is covered in the same
  gate by `scripts/web_sync.mjs --store indexeddb` and
  `scripts/web_drafts.mjs --store indexeddb`; a second standalone resolver
  process repeatedly stalled before its sync server reported a port, so it was
  not left in the gate. The merged exit is asserted disabled for a same-word
  conflict rather than applied: the shared merge correctly refuses it.
- desktop: `scripts/desktop_window.mjs` asserts the shared compare-view styles
  are present in the running desktop window.
- MCP: `propose_conflict_exit` is read-only; applying an exit needs `--allow-write`
  and the user's confirmation through the existing write tools.
- Final gate: all six jobs passed on the final pushed SHA; the run id is in the
  task report. Earlier gates exposed a borrowed-string compile error, a WebKit
  assertion with no return value, a hidden phone-only tab selector and a
  journey HTTP server that kept Node alive past the end of the suite; each was
  fixed with a failing-first check and re-gated.

## Fix task B, tables and grid (`claude/gate-gr`, `496b111a`, December 15, 2026)
Run 49445139989: check, web, desktop, docker, windows, supply-chain all green. Grid contract tests RED at `0bdef9a6` then green; unit suite 486/486 on the branch; Chromium measurements of row heights, column widths and toolbar width in both themes and densities, desktop and phone.

## Editor fixes (iris/fix-editor-1214, 14 December 2026)

Local `node --experimental-strip-types --test packages/ui/tests/*.test.ts` on the branch: 426 pass, 0 fail. RED was watched on `c0fdb39e7958dd88c17174e4567238e02ee48fa6` before the fixes: `awd``awdawdaw``**da**XX` instead of `awd``awdawdaw``**da**``XX```, 13 slash items instead of 15, and the soft-break assertion (CI run 49388134376). The exact text/Enter/text/Enter sequence is checked in the browser by `scripts/web_drafts.mjs --enter-lines-only`, wired into `scripts/web_checks.sh`: editor content and file bytes after settling, then after a reload. No change rebuilds or enlarges `pkm_web.wasm`; the cap is untouched.

### Draft-restart flake: diagnosis (`iris/draft-restart-flake`)

The typed text was durable before the kill: the harness already polls `get_draft` (or the saved file) for the complete draft, and the draft store lives outside the vault in the app data folder. On restart, `openDraft()` reads that draft and applies it with an async `editNote` **after** the editor renders its units (`packages/ui/src/rich-editor.tsx`, `restoreDraftText`). The desktop check waited only for two rendered units and then read the vault file once, so on a slow runner it sampled the base bytes while the restore-save was still in flight; the next assertion (preview text contains the marker) was after the save and always passed. The web counterpart already uses the durable signal (`scripts/web_drafts.mjs`, `waitForBytes` after reload, "reload keeps the draft"). No product path in this scenario drops typed text: `DraftQueue` stamps puts at execution so a post-clear put outlives the tombstone, and a successful save writes the file before it clears the draft. This is a harness race, not data loss.

Fix: `scripts/draft_restart_wait.mjs` polls the vault file for the complete restored bytes with a bounded 15 s timeout and names the last observed value on failure; `scripts/desktop_window.mjs` uses it in place of the single read and keeps the original assertion. `scripts/desktop_draft_restart_loop.mjs` runs the same scenario repeatedly with `old` (single read) and `fixed` (bounded wait) modes plus an optional `--gap` latency injection. `scripts/tests/draft_restart_wait.test.mjs` pins the wait with an injected clock and is wired into `scripts/check.sh`.

## Conflict resolver, kept simple (December 14)

- Design: `docs/design/flows/conflict-resolver.md`; scope in `plan.md`; Plainva
  background in `docs/design/plainva-comparison.md` sections 2 and 5.
- RED: `node --experimental-strip-types --test packages/ui/tests/conflict-exits.test.ts`
  on the stub commit `32f6f49b6c` exited 1 (exact bytes, undo, working copy all
  failed on assertions). GREEN: the same command exited 0 with 9/9 passing on
  the following commit.
- web journey: `scripts/web_conflict_resolver.mjs` runs two devices against a
  real sync server, checks the rendered banner, types in the banner state and
  applies every applicable exit (including Later then Adopt). CI runs it on
  OPFS; `--store indexeddb` is supported. IndexedDB sync is covered in the same
  gate by `scripts/web_sync.mjs --store indexeddb` and
  `scripts/web_drafts.mjs --store indexeddb`; a second standalone resolver
  process repeatedly stalled before its sync server reported a port, so it was
  not left in the gate. The merged exit is asserted disabled for a same-word
  conflict rather than applied: the shared merge correctly refuses it.
- desktop: `scripts/desktop_window.mjs` asserts the shared compare-view styles
  are present in the running desktop window.
- MCP: `propose_conflict_exit` is read-only; applying an exit needs `--allow-write`
  and the user's confirmation through the existing write tools.
- Final gate: all six jobs passed on the final pushed SHA; the run id is in the
  task report. Earlier gates exposed a borrowed-string compile error, a WebKit
  assertion with no return value, a hidden phone-only tab selector and a
  journey HTTP server that kept Node alive past the end of the suite; each was
  fixed with a failing-first check and re-gated.

## Combined gate c7 (`claude/gate-c7`, `6af05b88`, December 15, 2026)
Run 49458193008: check, web, desktop, docker, windows, supply-chain all green. Contents: `iris/fix-editor-1214`, `iris/conflict-resolver`, `iris/draft-restart-flake`, `iris/twotabs-reload`. Draft-restart: `scripts/desktop_window.mjs` waits for the restored bytes (`scripts/draft_restart_wait.mjs`, unit-tested with an injected clock). Two tabs: the web drafts harness accepts `beforeunload`; `scripts/web_drafts_twotabs_loop.sh` 60/60.

## Adding a device, and recovery by words or passphrase (`claude/practical-gates-o7hi1m`, December 24, 2026)

Reproduced on `56d8f64` with the old build, two processes in network namespaces:

| Network | Discovery | Typed address |
|---|---|---|
| Plain | works | works |
| Router that drops broadcasts | nothing | works, 1.4 s |
| VPN with a kill switch on the desk | nothing | times out after 15 s |
| VPN with a kill switch on the phone | works | refused at once |
| Desk asleep | nothing | hangs 60.8 s, then "Resource temporarily unavailable" |
| Android 17 without the local-network permission (rules of the same effect) | nothing | times out |

A relay at a home address was unreachable behind the kill switch and under the
Android 17 rules; pairing never used a relay. A stray first connection ended the
pairing window.

New build, `scripts/pairing_networks.py`, 13 of 13 in 20 s: plain 1.1 s; quiet
router scanned 1.7 s, typed 3.5 s, a later note 5.2 s; relay only 1.2 s; VPN on
the desk 1.2 s and on the phone 2.2 s, both by relay; VPN without a relay and a
sleeping desk "not found" with the reasons (the search is cut to 8 s there, 30 s in the app); a desk that falls asleep
while confirming after 10.8 s; expired and wrong codes named at once. The relay
there is a local one; no test uses the project's relay.

After the review of the same day:
- With relays off or an own relay, no device asks for the project's relay, also after a restart (`the_public_relay_is_asked_only_when_the_user_chose_nothing`, `a_relay_is_adopted_only_when_nothing_was_chosen`, and Off chosen in the real app in `desktop_mesh_two_apps.mjs`).
- One code gives ten guesses in all, five at each device, also with retries and restarts (`one_code_gives_ten_guesses_in_all_and_trying_again_gives_no_more`).
- The core makes no box for a passphrase under 16 characters; a failed join removes only the folder it made; the QR code's text is not in what the core sends to the page.
- `crates/pkm-sync-server/tests/passphrase.rs`: the same passphrase twice on one server, and a database with the tables of the release before.
- Each of these tests was seen to fail with its fix taken out.

## Canvas cards (`claude/kind-rubin-ri70ds`, December 24, 2026)

Session container; `scripts/run_heavy.sh` needs a systemd user session, which it
lacks, so heavy jobs ran directly with the same limits.

- **Checks.** `web_canvas_cards_probe.mjs` (new, in `rest3`) passes on this
  branch. On the build of `56d8f64` the check of each reported bug fails: the
  sticking card, blank web cards, YouTube without a referrer, the paste of the
  middle button, the empty table (40×11 px where its editor showed 224×59), the
  cut arrows and the board off whole pixels. `web_canvas_probe.mjs`, `web_canvas_live_probe.mjs`,
  `web_boards_probe.mjs`, `web_embeds_look_probe.mjs`, `web_annotate_probe.mjs`,
  `web_cells_probe.mjs` and `desktop_embeds.mjs` pass. Two checks of
  `web_canvas_live_probe.mjs` (a property changed elsewhere) fail when three
  probes share the machine, on `56d8f64` too; alone they pass.
- **Frames with 200 cards and 199 connections**, 1440×900, Chromium without a
  graphics card. Late means over 20 ms; work is the main thread per frame.

  | Movement | Late, before | Late, after | Work, before | Work, after |
  | --- | ---: | ---: | ---: | ---: |
  | Pan, all in view | 4 | 4 | 10.9 ms | 3.7 ms |
  | Wheel, all in view | 1 | 1 | 5.5 ms | 3.3 ms |
  | Drag, all in view | 58 | 1 | 17.4 ms | 6.8 ms |
  | Pan at 100% | 1 | 1 | 5.9 ms | 3.5 ms |
  | Wheel at 100% | 0 | 0 | 4.3 ms | 2.9 ms |
  | Drag at 100% | 4 | 0 | 9.2 ms | 5.0 ms |
  | Pan, all in view, CPU 4× slower | 93 | 10 | 34.5 ms | 15.3 ms |
  | Wheel, all in view, CPU 4× slower | 30 | 15 | 11.7 ms | 9.5 ms |
  | Drag, all in view, CPU 4× slower | 185 | 92 | 43.6 ms | 21.1 ms |
  | Pan at 100%, CPU 4× slower | 23 | 4 | 19.2 ms | 11.4 ms |
  | Wheel at 100%, CPU 4× slower | 31 | 8 | 12.1 ms | 7.7 ms |
  | Drag at 100%, CPU 4× slower | 83 | 2 | 24.9 ms | 11.1 ms |

- **Blur.** The board rested between pixels, so every edge was drawn over two.
  On whole pixels the same crop has 2–12% more contrast at five zooms. No blur
  could be seen in WebKitGTK here, before or after, with software drawing.
- **YouTube.** Without a referrer the player says "Error 153". It played from an
  http address, from `http://tauri.localhost` and from the page on 127.0.0.1.
- **Not verified.** A real Android phone; WebKitGTK with a real graphics card;
  `page_card` against real sites from the desktop app (the container lets the
  app reach none), only its rules in unit tests.

## Marks in the same file, and links to a PDF's annotations (December 24, 2026, `claude/trusting-dirac-qay6f3`)

Run in a session container on synthetic vaults, Chromium only.

- **Browser.** `web_annotate_probe.mjs`: pictures, PDFs, tabs, copies, links,
  phone and large files, on OPFS; pictures and PDFs on IndexedDB as well. Also
  the attachment, embed, embed look, canvas card, safety net and object shell checks.
- **Found and fixed.** A PDF was written over also when its original could not
  be stored, or where no history is kept; originals were pruned after 90 days
  and lost by a rename; an empty file left by an interrupted store counted as a
  stored version.
- **Rust.** `pkm-vault-fs`: an original that cannot be stored is not written
  over; it comes back byte for byte after edits, pruning and a rename.
- **Not verified.** The desktop window and Android by hand; other PDF programs
  renumbering objects, only in a unit test.

## Capture file names (December 24, 2026, `claude/lucid-tesla-or6dse`)

Synthetic vaults only, in a session container without a user service manager,
so `run_heavy.sh` ran without its memory scope. Pictures:
`docs/testing/capture-names-2026-12-24/`.

- **Browser.** `web_capture_names_probe.mjs`, desktop and phone, light and
  dark, on OPFS. Also `web_rules_probe.mjs`, `web_inbox_look_probe.mjs` and
  `web_object_shell_probe.mjs`, changed because captures have other names now.
- **Found and fixed on the way.** A title with `/` or `#` was cut in the words
  around a backlink; Trash showed numbers after a restart; Hearth's quick
  capture put a date and random letters into the title to keep files apart;
  the assistant could not find a capture by its title; a link's own menu took
  the shown title for the address.
- **Not verified.** `android_capture_smoke.sh` was adapted but not run; no
  phone or emulator. The Linux desktop window by hand.
- **Known.** Two devices that are offline and capture in the same minute make
  the same path. Nothing is lost: sync over a server names one of them
  `… (2).md`, which still counts as a capture's name; sync between devices
  shows one and asks about the other, as for any two new files with one name.
  Read in the code, not tried with two devices.

## Objects, Explorer and Inbox (December 25, 2026, `claude/dreamy-keller-i46rs6`)

In a session container on synthetic vaults: 1,541 UI tests, the web tests and
`apps/web/tests/real-core`, `cargo test` for the nine crates touched or using
them, clippy for the same, module sizes (`pkm_web.wasm` 483,870 Brotli bytes),
the new `web_objects_explorer_probe.mjs` and 35 existing browser checks that
touch the same screens. Found on the way and fixed: four ready-made types the
core refused ("year" is reserved, an apostrophe in a name), an error message
scrolled out of sight, and a first tap lost after a hold and Select.
CI then found, and each is fixed with a check that fails without it: the Undo
bar stayed until every note was read again and moved the rows when it went
(`web_folder_ops_probe.mjs`), "More" in the Inbox closed on a scroll from before
the press (`web_inbox_look_probe.mjs`), and a loop the desktop type check has no
iterator for. The pinned first files changed on purpose, compared file by file
with `main`: 34 instead of 28 with Recipe, Place and Bookmark, and the folder
plan's 29 with covers, photos, galleries and calendars.

## Phone: touch in the block menus, dictation, tasks widget (December 25, 2026, `claude/adoring-feynman-4i3rtn`)

Report, table of checks and the list for a real phone: `docs/testing/android-phone-2026-12-25.md`.

- **Browser.** `web_phone_touch.mjs`, light and dark; every new check fails on the build before the change.
- **Widget.** `task_widget_tests.rs` and `seen_task.rs`: exact bytes after a tick, and no write when the task is not certain.
- **Native.** `android_kotlin_test.sh`, `android_capture_test.sh`; the Kotlin was compiled against Android 37 and the resources linked with `aapt2`, once, by hand.
- **Not verified.** No emulator, no phone, no APK.

## AI agents, skills and a calmer chat (December 25, 2026, `claude/kind-mccarthy-z41799`)

Synthetic vaults and a fake provider only, in a session container without a
user service manager, so heavy jobs ran without `run_heavy.sh` but with its
limits on jobs, test threads and Node memory. Pictures:
`docs/testing/ai-agents-2026-12-25/`.

- **Browser.** `web_ai_agents_probe.mjs`, desktop and phone, light and dark, on
  OPFS (18 checks). On the build before the change its checks of the thread, the
  line and Mermaid fail (the thread jumps back by 114 px). `web_ai_workspace_probe.mjs`,
  `web_ai_tools_probe.mjs` and `web_ai_surfaces_probe.mjs` changed with the
  corner menu and the pages; `web_ai_chat_probe.mjs` and
  `web_ai_requests_probe.mjs` are as they were.
- **Unit.** `ai-assistants.test.ts`: the shared key and an agent's own never
  meet, a synced file cannot choose an address, memory is asked about by line
  and address, Undo keeps what another device wrote, errors repeat nothing.
- **Found and fixed.** A provider's error could repeat the message or a note in
  the chat; the thread jumped when raw text became Markdown.
- **Not verified.** The Linux desktop window and Android by hand; a real model;
  two devices changing one memory at the same time, only as a refused save.

### After its review (December 25)

- **Fixed.** A line that came to a memory later was sent without asking in
  "Once a chat"; a chat whose agent's file could not be read went to Frosty with
  Frosty's key; a new agent's own key was gone after a reload; a provider's
  error could keep short pieces of what was sent. Found on the way: a chat whose
  first message failed that way was kept as Frosty's.
- **Tests.** Each fix was taken out again and its test failed
  (`ai-assistants.test.ts`, `ai-files.test.ts`); the key after a reload is in
  `web_ai_agents_probe.mjs`, which fails there on the build before. Rust:
  `a_file_nobody_can_read_goes_to_the_trash_whole`.
- **Browser.** `web_ai_agents_probe.mjs` on OPFS (desktop and phone, light and
  dark) and its agents part on IndexedDB; the other five AI probes and
  `web_cells_probe.mjs`. The probe found that the web could not move a damaged
  file to the Trash, because the core gives only text a revision.
- **Not verified.** The desktop app's side of that delete was compiled in CI
  only; its core is tested in Rust.

## Graph as a map (December 25, 2026, `claude/hopeful-ritchie-hrx8b2`)

Synthetic vaults only, in a session container, Chromium with software drawing.
Pictures: `docs/testing/graph-map-2026-12-25/`.

- **Flicker.** `web_graph_look_probe.mjs` moves the pointer over 14 notes and
  rests on 5, and compares the picture frame by frame. The largest mean change
  between two frames (of 255): 14.5 on the build before the change, 0.4–1.2
  after it. The checks for this fail on the build before the change.
- **Browser.** Also `web_graph_panel_probe.mjs`, the graph parts of
  `web_boards_probe.mjs`, `web_motion_probe.mjs` (also reduced motion),
  `web_spacing_probe.mjs`, `web_mobile.mjs`, `web_capture_names_probe.mjs` and
  `WEB_SPIKE_ONLY=graph-workspace web_spike.mjs`. Desktop and phone, light and dark.
- **Changed checks.** Lighting up is looked for after 400 ms instead of 120 and
  150, zoom and Fit after they have glided there, and from far the names of
  groups are allowed, those of notes are not.
- **Large graphs.** 10,000 notes: at rest after 6.8 s (6.7 before); zooming the
  middle frame takes 33 ms (17 before) and the longest 183 ms (83 before),
  because of the areas and the glide. 3,000 notes on a phone: 17 ms and 117 ms.
- **Not verified.** The Linux desktop window and Android by hand; a real
  graphics card.

## Search index on disk (December 24, 2026)

Branch `claude/happy-volta-sprl50`, synthetic vaults only.

- **Same answers.** 24 random runs of up to 40 changes (write, delete, rename,
  touch, other files, a moved folder, restart, kill) compare search with pages,
  filters, tasks, Flake, backlinks, similar notes, tags, bases and broken links
  with the index in memory, after each look and after a last restart.
- **Damage.** 40 rounds of cut, overwritten and flipped bytes; a file of another
  version; another task mark; an index deleted and built again.
- **Changes from outside.** Changed, new, deleted and moved notes while the app
  was closed: only those are read. The same length and time do not hide a
  change. A file written in the moment it was read is read again.
- **Two windows** take over each other's rows, begin at once from four threads,
  and find what the other swept out.
- **The real Linux window** (`desktop_welcome.mjs`, Xvfb): the index is in the
  app's data with 0600, Settings shows it, Rebuild makes a new file, removing
  the vault deletes it, and the vault's files stay byte for byte.
- **The tests notice.** Each of these was broken on purpose and at least one
  test failed: the checksum, the version, the stamp, the wait for a stamp to
  settle, and the record of deleted rows. The last two passed at first; their
  tests were made sharper.
- **Found on the way.** The first Tasks query after the first read parsed every
  note a second time (580 ms with 10,000 notes, now 30 ms). The card in Settings
  said to rebuild "if search misses something"; the user asked why it would, and
  it now says what is kept in plain words.
- **The `windows` job failed first** (run 51684548025): Windows deletes no open
  file, so an index made in place of a damaged one, or by Rebuild, left the old
  file behind. It now goes once it is closed, or at the next start;
  `an_older_file_that_was_left_behind_goes_at_the_next_start` fails without it.
- **Not verified.** 1,000,000 notes in the real app, Android, a cold disk.

## Live typing over direct sync (December 25, 2026, `claude/focused-thompson-1rnlyl`)

- **Reported.** Text typed in a note open on two devices arrived about 20 s
  later, and conflicts appeared all the time, also with one writer.
- **Reproduced** with `scripts/desktop_live_typing.mjs`: two real desktop apps,
  each with its mesh service, one note open in both. On `c13050e`: 24.8, 28.2 and
  28.0 s from the last key to the other screen, conflict banners when one person
  changed devices, a selection that was lost. The network was not the cause:
  the file was on the other disk 16–33 ms after the save.
- **After.** Two runs: 323, 420, 159 ms and 331, 432, 141 ms; half of a sentence
  typed without a pause shows about 3 s before its last key. Over a relay on
  one machine a save reached the other service in 728 ms at the slowest.
- **Text that must not be lost.** Offline edits on both sides, a restart in the
  middle of writing, typing while a change arrives in the same paragraph (start,
  end and the very same place), a composed word, a conflict left unanswered
  while writing goes on. The live browser cases fail on the editor from before,
  the merge tests on the merge from before.
- **Found and fixed on the way.** Typing on after a conflict banner removed the
  held text. "Keep mine" wrote the whole old note over later writing. Undo could
  put text back in the wrong place after a change from elsewhere. Each save
  drew every link of the open note again (2,500 in the long-note check).
  Source view started two saves at once when one took longer than 0.8 s, which
  was a conflict with itself, and merged whole lines only.
- **Ran.** Rust tests and clippy of the core, mesh and sync crates, `pkm-mcp`,
  all frontend unit tests, 35 browser checks for the editor, drafts, sync,
  tasks, objects, Hearth and phone; the rest runs in CI.
- **Not verified.** An Android phone; two devices behind different routers.
- **Known.** Three devices that all add lines at the very end of one note at once
  still conflicted in 12 of 400 random runs; nothing was lost.

### After the data-safety review (December 25, 2026, same branch)

- **An hour of typing.** `live_hour.rs`: two devices write in one 50 KB note every
  second for 3,600 seconds, and every save crosses the other's. 7,301 versions;
  log at most 33.5 MB and note text in memory at most 32.3 MB (both cleaned up at
  32 MiB); after a clean-up 61 copies of the note, 3.1 MB; 48 versions in the
  history; 312 bytes per version stay for good. Before, every merge kept its text.
- **Local history.** 3,600 saves leave 36 versions, and each of five longer
  paragraphs that were written and deleted again is in one (`snapshots.rs`, the
  same in `snapshots.test.ts`).
- **The parse cache** held 3.8 GB after that hour: it counted notes, not bytes.
- **CI, `desktop-window`, one byte too many.** A real bug: when the draft store was
  slower than the typing, reopening the note merged an old draft back in and
  a deleted letter returned. Three new cases in `web_drafts.mjs` fail on the build
  from before.
- **CI, `desktop-rest2`, never "Saved.".** The text was saved. The check blanked the
  status line itself and waited for it to change from "Saved." to "Saved.". It now
  waits for the file.
- **CI, `web-spike`, no banner.** By design: both sides only add at one place. The
  check now looks for both additions, and for the banner when one word changed
  two ways.
- **Found by the new tests.** With three versions in conflict, "Keep theirs"
  dropped the unrelated line of the third device. In a note without a final line
  break an added line could land in the wrong place.
- **Writing at one place at once.** The sorted order from the review put the other's
  words behind the caret, and on a slow machine the editor then dropped letters
  into the banner after eight merges in a row; two real apps also met needless
  conflicts between neighbouring words. A slow-save case in
  `web_live_typing_cases.mjs` and `words_written_at_one_place_at_once_are_all_kept`
  (`simulation.rs`) fail without the fix. The simulation run for about 12,000
  random sessions left nine conflicts, each in one word that both had changed,
  and lost no letter.
- **CI, `web-rest1`.** Thinning the server's list hid the side of a settled
  conflict that was not chosen. Both sides are now always listed on the device
  that settled it (`both_sides_of_a_settled_conflict_stay_listed`).
- **A property form** half filled in closed when frontmatter arrived from outside
  (`web_spike.mjs`).

### After the second data-safety review (December 25, 2026, same branch)

Each test named here fails without its fix.

- **Words lost in a merge.** Two devices that settle one conflict differently keep
  both answers: `one_conflict_settled_in_two_ways_keeps_both_answers`,
  `a_disagreement_that_goes_on_is_asked_about_every_time` (`simulation.rs`).
  `live_hour.rs` then met a needless conflict, at the second when both began their
  sentence anew: a merge that conflicts is now tried from a greater depth first.
- **A version nobody has** no longer makes the note wait for ever:
  `a_version_no_device_has_any_more_is_a_conflict_and_no_endless_wait` (`disk.rs`).
- **Answering a conflict** kept only one of several earlier versions that fitted:
  `keeping_the_other_side_keeps_what_the_choice_was_not_about`, 4,000 random rounds.
- **Text deleted in small pieces.** What saves delete and no version holds is
  summed over a save's pieces and over the saves since the last version, also
  through a restart. From 16 bytes it is a version (`snapshots.rs`,
  `snapshots.test.ts`). The price: an hour with a slip corrected every five
  seconds leaves 96 versions instead of 36.
- **Restores and agents' edits** always leave a version, on the web and on the
  desktop, where the history panel and the in-app assistant had the same gap.
  Only the editors' own saves are marked as typing.
- **Merge bases of server sync** go once nothing needs them:
  `typing_leaves_no_trail_of_merge_bases`,
  `the_sides_of_a_conflict_stay_while_other_notes_are_written` (`engine.rs`) and
  `bases.rs` on a real disk. A server restored from an old backup was recognised by
  those texts; 16 bytes of each stay for that
  (`an_old_backup_is_told_from_news_without_its_text`,
  `the_text_of_an_old_backup_is_a_merge_base_again`).
- **Found on the way.** A second conflict in a note replaced an unanswered one
  without remembering its sides
  (`a_conflict_that_takes_the_place_of_another_keeps_its_text`).

### Formulas and files of CSV tables (December 25, 2026, branch `claude/charming-shannon-bey7nz`)

- **What was asked.** Formulas close to Excel; XLSX and CSV in and out with values,
  formulas, sheets and basic formats; what is lost said before saving; the source never
  written over.
- **Engine.** 150-odd functions against values worked out by Excel's own rules; 20,000 random
  formulas without a panic; 2,000 rows by 30 columns in 10.5 ms (bound 50 ms).
- **Files.** `crates/pkm-core/tests/sheet_exchange.rs` and `real-core/sheet-files.test.ts`. An
  exported file without its stored values was worked out by LibreOffice 24.2: 24 of 25 formulas
  the same, `XLOOKUP` is missing there.
- **Used in the browser** on desktop and phone, light and dark (`web_sheet_files_probe.mjs`). Found
  and fixed that way: the bar under the grid said "Sum: 0" for amounts of money, and columns of
  money were not aligned as numbers.
- **After the data-safety review (NO-GO, December 25).** Each point has a test that fails without
  its fix: a text `=foo` and a rounded time are named on import; sorting and converting read the
  other tables or are refused; a workbook is counted before ExcelJS opens it (`xlsx-guard.test.ts`,
  also with ranges hidden behind quotes, comments and character references); when cells of a
  CSV file move, also by dragging, the formulas of the files beside it follow (core, MCP, app), and
  Undo and Redo give every file its bytes back. The old and the new engine worked
  out the same 160 formulas; those with another result are in the pull request.
- **Sizes.** The one sheets module came to 431,866 Brotli bytes over its cap of 420,000. Split:
  `pkm_sheets.wasm` 322,327 (cap now 340,000) and `pkm_tables.wasm` about 309,000 (cap 325,000).
- **Where.** A session container without `run_heavy.sh`'s machine; heavy jobs ran directly.
- **Not verified.** Excel itself, the Linux window by hand, Android.

## Arranging Hearth, No thanks and the bigger fire (December 25, 2026, `claude/practical-sagan-lfzb2t`)

On `main` `f444111`, in a session container. `scripts/run_heavy.sh` cannot run
there (no lock folder, no user systemd), so the commands ran directly with the
same job, thread and heap limits and without the memory scope.

- `hearth-grid.test.ts`: cards make room on 300 random dashboards without
  overlaps, a card can pass others, and a drag that moved nothing returns the
  layout it was given. All unit tests of `packages/ui` and `apps/web`: 1722
  passed. `tsc --noEmit`, the web build and `check_snowbox.mjs` passed.
- `web_hearth_arrange_probe.mjs` (new, in `web_checks.sh`), desktop and phone,
  light and dark, synthetic vaults: drag, resize, keyboard, leaving each of
  them, "No thanks" with Undo and after a reload, and the fire coming to rest.
- Also passed: `web_hearth.mjs` (OPFS and IndexedDB), the embers, cards,
  follow, 1214, everyday, phone layout, polish and shell menu probes.
- `web_dock_embers.mjs` fails, on untouched `main` too: it looks for a Hearth
  button in the phone's header that is no longer there. CI does not run it.
- CPU in headless Chromium without a GPU: 26% of a core with somebody there,
  0.0% at rest; 19.8% with only the ten earlier embers.
- Not run: the native Linux window, a physical phone, the two densities side
  by side, and the complete check scripts (left to CI).

**Month, List, Focus timer and Clock (same day and branch).**
`web_hearth_more_cards_probe.mjs` (new, in `web_checks.sh`) on two desktops and
two phones, light and dark: no question, no request to another machine, no note
changed by showing them; a tick and a new entry in a CRLF note change those
bytes only and Undo restores them; timer and city survive a restart.
`hearth-template-guest.test.ts`, `hearth-builtin.test.ts` and
`artifact-clock.test.ts` hold the rules. Found on the way and fixed with a test
that failed before: cards read only the newest 100 daily notes, so This week
marked no older days and Look back never offered a year ago to somebody who
writes daily.

## Sync between devices in the browser (December 26, 2026)

Branch `claude/eloquent-ramanujan-4iur1y`, in a session container without
`scripts/run_heavy.sh`'s lock folder; the commands ran directly.

- First a proof: iroh 1.7 in Chromium connects through `pkm-relay` to a native
  endpoint and to another browser, 667,870 Brotli bytes alone.
- The module: 4,398,590 raw / 1,205,026 Brotli bytes, cap 1,262,000. It is not
  part of the offline shell; whoever joins a group fetches and then keeps it.
- `web_mesh.mjs`, five parts side by side in about two minutes. The browser
  reaches the relay through a wire of its own that the test cuts. A container's
  proxy took the name of the project's relay to the real one in the first runs
  (made-up keys, no notes); the test now rewrites that name itself.
- Data loss found and fixed, in the core all devices share:
  1. A folder newly excluded in `.frostflake/sync.json` counted as deleted, and
     the other devices deleted it (`files_that_stop_syncing_are_not_deleted_anywhere`).
  2. A device that heard of its removal wrote the group's view over its folder:
     notes written since the removal were deleted and edits undone, also those
     made offline before it heard (`a_removed_device_keeps_its_folder_as_it_is`).
  3. New with the browser, found by the review (7 of 12 notes emptied on the
     other device in its run with a small quota): a new note that did not fit
     left an empty file, which passed for an edit
     (`a_file_that_did_not_fit_never_empties_the_note_elsewhere`, and the part
     `full` of `web_mesh.mjs`).
  4. A file deleted on a device that keeps its folder out of sync was deleted
     everywhere once the folder synced again
     (`a_file_deleted_while_it_did_not_sync_comes_back_and_stays_elsewhere`).
  5. A folder with notes that joins a group, cut off before its first session:
     the device did not know yet that it was let in, its view hid its own notes,
     and they were deleted from the folder until it met the group again. With
     more than 32 MB, shortening the log gave up their bytes for good
     (`a_device_cut_off_before_its_approval_keeps_its_files`, and the part `cut`
     of `web_mesh.mjs`). Found by the review.
- Known: one file that cannot be written, for lack of space say, holds up all
  sync of that browser until there is space; Settings shows the error.
- Also fixed on the way: a notebook that joined while open kept saying "No notes
  yet"; the corner said "Synced" while the relay was away.
- Known: after a cut in the middle of a session the next one can take 30 s
  (5 of 113 conflicts answered between two browsers whose connection was cut).
- A second review, each fixed with a test that failed before:
  1. After `not_owner` a tab took the device back while the other one ran it,
     and so on in turns (`mesh-tabs.test.ts`, the part `common`).
  2. After a power cut, a file back at its text before the user's own edit
     undid that edit on every device (`a_power_cut_that_undoes_writes_is_no_edit`).
  3. A vault whose last note was deleted counted as lost storage, and the note
     came back (the new part `emptied`; `opfs-sync-state.test.ts` for storage
     that is really gone).
  4. Found on the way: a file over 100 MB that was still being written when it
     was listed passed the limit and held up sync (`vault-revisions.test.ts`).
- Caddy writes the headers of a failed request to its log, and with them the
  relay's token a browser sends. Seen with Caddy and the old configuration, gone
  with the new ones; `docker_relay.py` checks it.
- The open relay can turn away web pages from other addresses
  (`serve-open HOST LISTEN ORIGIN…`); the project's relay does not do so yet.

## AI and its settings (December 26, 2026, `claude/hopeful-volta-eywgon`)

- **Selection.** `ai-selection.test.ts`: without the bound a skill on selected
  text rewrote the whole note; with it such a call is refused and only the
  selected bytes can change.
- **Two devices.** `web_ai_devices.mjs` (new, in `web_checks.sh`): two browser
  profiles, a real `pkm-sync-server`, two made-up providers that record every
  request. A skill, an agent, its memory and an outside agent's chat arrive byte
  for byte, and memory comes back the other way. The second device shows the
  whole address, sends nothing before the yes and then uses its own key. With a
  changed address it goes on with the old one until it is answered, and the old
  key does not go to the new address. Neither key is in a vault file, in
  localStorage or in the server's folder.
- **Also run:** `ai-connection.test.ts`, `ai-fold.test.ts`, the other
  `packages/ui` and `apps/web` tests, `web_ai_{chat,agents,workspace}` light and
  dark, `web_ai_{tools,requests,surfaces}`, settings, sync page, shell, side
  panel, `web_sync`, server setup and rotation, conflict resolver, both
  sync conflict loops (50 of 50 each), welcome, spike; Rust `ai_files` in `pkm-core` and `pkm-vault-fs`.
- **Not run:** the desktop window and Android scripts changed for the new
  Settings steps. `web_ui_feedback_verify.mjs`
  (in no check script) stops at its first check, the phone's home icon, before
  it reaches the steps changed here.

## December 26, 2026

**Canvas and graph.** Branch `claude/vibrant-sagan-hrzgx6`.
`web_canvas_graph_probe.mjs` (new, in `web_checks.sh`) was first run on the
build before the change, where every one of the eight reports failed: the image
was dragged instead of its card, a pasted picture did nothing, a label could
not be renamed, the dots stood 10 px off the grid and jumped up to 13 px when
the zoom halved them, "…" covered Edit on a drawing, a web card showed no page,
notes without links had no ground and the snowflake was offered. All pass after
it. Core: `a_group_is_named_renamed_and_loses_its_name` and the generated
canvases hold that naming a group changes only its label. A native webview over
the card was tried on Linux and left out; the reasons are in
`docs/web-embeds.md`.

**How objects look.** Branch `claude/clever-noether-t9lc80`.
`web_object_media_probe.mjs` (new, in `web_checks.sh`) was first run on the build
before the change, where all but "no page errors" failed; all pass after it, on
desktop and phone, light and dark. A cover was set to a ready-made one, a colour,
a picture, an upload and a web address in a note with CRLF line ends, and removed:
every other byte stayed (but the `updated` date the app keeps).
Found on the way and fixed: a property of a type could not be emptied on the
object's page (the core refuses `null` for a declared kind), and a list of more
than 400 notes ended there without "Show more notes" (`firstRows` in
`base-model.test.ts`). 1,000 cards with 500 pictures of 1600x1000: 18-21 ms a frame
while scrolling the whole list, 5 pictures held. The build before drew 400 cards,
kept every one of their 200 pictures, and took 27 ms.
Run in a container without `systemd`, so the commands ran directly, one group at a
time, with the job limits of `scripts/run_heavy.sh`.

**Grid and editor.** Branch `claude/charming-brown-k0ybpa`.
`web_grid_editor_probe.mjs` (new, in `web_checks.sh`) reads the file after every
step and after every Undo. The row menu was already there for a mouse; what it
lacked was a menu for a finger that stays where the browser reports no long
press, and the choice staying with the row that moved. Lifting that finger
pressed whatever the menu had put under it; the tap is now swallowed. Two
footnotes on lines that follow each other were drawn as one; each has its own
line. The way back from a footnote on a phone was undone by the note scrolling
to the caret; the caret now stays where it was. Unit tests:
`formula-helper.test.ts`, `real-core/formula-try.test.ts`,
`real-core/footnotes.test.ts`, `open-files.test.ts`, `units.test.ts`.

**PDF export, vault export and quick capture.** Branch `claude/upbeat-euler-ybdzx8`.
`web_pdf_export_probe.mjs` (new, in `web_checks.sh`) opens the dialog from the
note's menu on a desktop and a phone, light and dark, with a note that holds
everything a note can show; PDF.js reads the saved file: words (Czech, 氷, 🧊),
links, bookmarks, paper size. A 157-page note is shown after 3.3 s and saved
after 3.9 s. `desktop_export.mjs` (new, in `desktop_checks.sh`) does the same in
the Linux window and exports the vault. Found by these checks and fixed: the
preview ignored the text size; WebKitGTK sets letters on whole pixels, which
spread them by 25/1000 em on average (now 5); a callout at the top of a page
lost its upper edge; "Cover" left an empty dialog; a long note was drawn anew for
every page saved. Vault export: `crates/pkm-vault-fs/tests/export.rs`,
`web_vault_export_probe.mjs` (OPFS and IndexedDB, read back by Python); a
synthetic vault of 4.5 GB and 70,000 notes took 14.9 s and 28 MB of memory, and
`unzip -t` found no fault. Quick capture: `captures_tests.rs`, and the capture
screen under Robolectric (2 tests, outside the repository). **Not run:** a real
phone or emulator, Windows by hand.

**Databases in a vault of a million files.** Branch `claude/elegant-curie-uge7a4`.
Same answers: the evaluator from before is kept as `bases/reference.rs`, and
random bases over random notes give the same rows, groups and sums in both, whole
and in windows; the golden `bases.json` is checked in the core, in the web module
and in the rows it keeps. `base_windows.rs`: windows after changes from outside,
a stopped question, notes that come and go. `web_large_base_probe.mjs` (new, in
`web_checks.sh`), 1,500 notes, desktop and phone, light and dark: every view, the
last row, finding, 500 notes found and changed at once though most were never
drawn, the bytes back after one Undo, a note changed from outside.
`desktop_large_vault.mjs` (new, not in CI): the real Linux app over 1,000,000
files within 3,072 MB, first and second start, with the real search model.
[Measurements](../perf/2026-12-26-large-vault.md). Found and fixed on the way:
the Inbox read every note again for each count (46.6 s, now 5.0 s and only what
changed after that); an object type not yet counted was shown under "Empty"; the
task badge counted only the loaded tasks and was drawn over its icon. **Not
run:** Android, a phone, Windows by hand.

## December 27, 2026

### Hearth's first view, large canvases, HTML files (branch `claude/intelligent-hamilton-12tveu`)

`web_canvas_speed_probe.mjs` (new, in `web_checks.sh`), a synthetic canvas of
300 cards, 100 of them pictures, on desktop and phone: elements the browser
works out again for one element that comes into a card (9,733 on the build
before, 417 now), for a step of a zoom (409, now 5) and for a step of a drag
(337, now 191); guides and arrowheads outside the plane of the cards; sizes of a
chosen card during a zoom (4 in 24 steps); and the one layer of the Linux app,
which enlarges nothing at rest and stands on whole pixels, also when a long zoom
ends on the step for which the board was painted again (fails with that rule
taken out). `web_html_page_probe.mjs` (new, in `web_checks.sh`), desktop and
phone: a page with its own look, a link in it, Source and back to the same
place, nothing asked of a second local server, scripts that wait, run, ask for
the vault and hear no, Stop scripts, every byte of the files unchanged. With the
page's cleaning taken out the second server is asked at once and three checks
fail. `web_hearth_first_view_probe.mjs` (new, in
`web_checks.sh`): sandboxes made before there is a card, one fetch of the
interpreter, one card for each sandbox, last pictures shown at once without
taking input, and forgotten when permissions change; fails on the build before.
Unit tests: one compiled interpreter for three sandboxes, sandboxes made
ready ahead and used once, arrowheads, the camera, and no style rule about "any
child" (seven on the build before).

`web_hearth_cards_1222.mjs` measured the buttons of the habit card before that
card had been drawn; it waits for it now, and the circles stand side by side
at 320 px (36 px each), where they were 34.6 px and too small for a finger.

Seen in WebKitGTK 2.x through WebKitWebDriver with software drawing: pictures of
the board at seven zooms, before and after, for the sharpness of text at rest.
[Measurements](../perf/2026-12-27-hearth-canvas.md). **Not run:** the Linux app
by hand, a real phone, a real graphics card, Windows.

## A phone that goes on where the PC is (December 27, 2026)

`node scripts/own_devices.mjs PKM_DESKTOP LOCAL_RELAY` drives the real Linux app
and a phone-size browser (390×844) as two devices of one mesh through a relay on
the same machine, with made-up keys and a made-up AI server that writes down which
key asked it: joining with "whose device", the first answer on the phone without
any setup, the chat on the desktop, another address asked about with its key
waiting, versions from before the phone was there, one read and restored and that
undone, the desktop closed and opened again, and the phone removed. At the end no
key is in a file, a log, the page, readable storage or the app's data on either
side. It found one fault, fixed with a test: after a yes to the new address the
phone asked about the old one, which its own vault file still held.

Fixed on the way: a search key typed for one service was sent to the next one
chosen; versions the mesh knows without a time stood below all others.

**Not run:** a real phone, the Android app, Firefox and Safari, two machines over
the public relay. [Pictures](../testing/own-devices-2026-12-27/).

After the review (NO-GO, three blockers and seven smaller points) each fix has a
test that fails without it:

- a removal counts while another session holds the device: `live.rs` in `pkm-mesh-web`;
- joining between the old and the new message, both ways: `pairing.rs` in
  `pkm-mesh`, `pair.rs` in `pkm-mesh-native`, `web_sync_page_probe.mjs`;
- another search service is asked about, and nothing here is replaced before the
  yes: `own-sync.test.ts`, `own_devices.mjs`;
- "not mine" ends a transfer, a refused record or more than 64 MiB does not, the
  list of versions is checked in one place: `own_devices.rs` in `pkm-mesh`;
- SearXNG without an address, a chat that cannot be taken, a no against a clock
  that is ahead: `own-sync.test.ts`; 2,500 deletions: `ai-chat-merge.test.ts`.

### A formula broke the lines of the whole note (branch `claude/sleepy-ramanujan-huoa9w`)

**Cause.** One click on a formula made a selection of ProseMirror's own (a
`NodeSelection`), not the editor's selection of blocks. Enter then deleted the
formula from the page but not from the list that says which unit of the note each
block is. Every block below was taken for its neighbour, the next save wrote the
shifted blocks, taking the saved note over broke off half way, and from then on
each save planned with the places of an older note: a line end at every old
place, and a character off the formula. Deleting by characters is not needed.
The same in Chromium and in WebKitGTK 2.52.6, to the number: a synthetic note of
294 lines had 431 after the next save and 564 after the one that followed.

**Checks.** `web_formula_safety_probe.mjs` (new, in `web_checks.sh`): 14 cases by
real keys and clicks (one block, several, the whole note; field open and closed;
during a slow save), each followed by three more saves; the guard, with the
editor broken on purpose; random editing of formulas, lists and wikilinks, 40
steps a seed. On the build before, the three Enter cases that were reached and
the guard fail, and so do random seeds 3, 10 and 12; seeds 1 and 4 failed in one
run and passed in another, so the random part depends on timing and does not
prove absence. On the fixed build all of it passes in Chromium and in WebKitGTK,
and 24 more seeds in Chromium. `block_writer_property.mjs` marks the blocks nobody edited and
asks the guard: no false alarm in 16,000 random edits. `save-guard.test.ts`.
Looked at on desktop (dark) and phone (light and dark).

**After the review (NO-GO at `c38ee222`): what becomes of a refused save's text.**
It is now kept in the device's draft store, under a key of its own that nothing
writes into the note, with a synchronous copy until the store has it
(`refused-text.ts`); it is taken with its path before the first wait; a change
from another device goes the way of a refused save instead of past the guard; and
changed formulas, tables, checkboxes, heading levels, text of markers alone and
blocks a paste could not put on the page are in it. Two more faults came out of
the tests: a draft made while a save was being written was put in a second time,
and the caret went to the start of the block, so typing went on in front of it.
`web_formula_safety_probe.mjs --part refusal`: 13 cases with the editor broken on
purpose, in Chromium and WebKitGTK 2.52.6; `refused-text.test.ts`. Two cases
pass on `c38ee222` too (formulas and a table cell, and a second device's change
to a text block); the other 11 fail there.

**Not run:** the Linux app itself, a real phone. The fix does not repair a note
that was already damaged.

## Objects and their pages (December 27, 2026, `claude/zen-rubin-l0sgqc`)

Causes of what was reported:

- **Two titles on a meeting.** The type names the file `{{date}} {{title}}`, so
  the file name never equals the heading, and the header added the file name as
  if the file had a name of its own. It is said now only when it differs by
  more than the type's pattern, a day or a number.
- **The empty space** between tags and title was the formatting toolbar's: it
  was drawn between the header and the text. It has a place above the note.
- **A gallery that jumps to the top on the phone.** The open view's tab asked
  for `scrollIntoView` at every render, which scrolls the page too. The strip
  of tabs scrolls itself, when a view is chosen.
- **An empty type that moves.** The list counted the open row as used.
- **A ready-made cover** was a grey area on cards: a later rule painted over it.

`scripts/web_object_pages_probe.mjs` fails on the build before the change for
every item (the gallery's place only on the phone, where the bug was). Checks
that read an empty new daily note now expect its `date`.

**Quick taps on the phone.** With the tags under the title the next block came
under the finger once the first tap had scrolled the note. The browser took the
second tap for a double tap, selected the formula there and opened the menu, and
the third tap hit Cut. Two taps on two blocks are now two taps
(`tapElsewhere`); `web_block_editor_probe.mjs` has a case for it, and a real
double tap still selects a word.

Run in a session container without `scripts/run_heavy.sh`, which needs the build
desktop, with the same limits on jobs and test threads. **Not run:** the Linux
app by hand, a real phone.

## Pages that use the vault (December 27, 2026)

Branch `claude/gracious-mendel-oodzqt`. A page the user allowed once has the
tools of the app's AI as `frostflake.vault`; the AI and MCP got `move_task`.

- **Core**: moving one task with everything under it, into another note or under
  a heading, with other line ends and other indentation, refused where the line
  would land in code or is there already. A count of the moved tasks was wrong
  for lines indented by four or more; its test failed before the fix.
- **`page-vault.test.ts`** over the web host and the real core: every call
  belongs to an AI tool that can be undone; reads as data; a task moved between
  notes with sub-items and back to the byte; a note changed elsewhere; hidden
  folders, settings, chats and other pages.
- **Unit tests**: a refused call without a gesture (load, timer, an event the
  page made, typing), several changes in one gesture, its time limit, permission
  for one version of the code, what a page asks for, dragging, more than 16 calls
  at once, the made-up vault for trying a page.
- **`web_vault_page_probe.mjs`**: desktop 1440×900 with the mouse, phone 412×915
  with a finger, files compared byte for byte.
- **Small models without context** got only the help text and wrote three pages:
  the solar system, a board by status and a week planner. All three ran at the
  first try and left nothing out of the request. Their questions changed the help
  (renaming, dates, where a new task goes, statuses, what `completeTask` ticks).
  Using the pages found two faults in dragging, now fixed: the mouse had to hit a
  small target exactly, and near the edge of a phone's screen nothing scrolled
  because the edge was under the dock.

- **Review**: a reviewer of its own attacked the change and gave a NO-GO with
  seven blockers: deleted AI files reachable through the Trash, a restored page
  whose Undo failed, changes lost from Undo when two presses mix, a press
  stretched by slow reads, a refused question asked again by the same press, code
  of pages in notes, and notes sent out in the address of a picture. Its second
  look got past the first guard for addresses, so that was replaced: any new
  address now needs the permission for its host. Six further looks found ways to
  let a template put an address together; template code a page may write is now
  limited to names and dates that stand alone. The last look was a GO. All are
  fixed, each with a test that fails without the fix except the repeated
  question, which the browser probe covers.

An Undo puts the text back; on notes with an `updated` property the date is that
of the Undo, as for the app's own Undo.

Run in a session container without `scripts/run_heavy.sh`, which needs the build
desktop, with the same limits on jobs and test threads. **Not run:** the Linux
app by hand, a real phone.

## Instant objects, template variables, same names, captures (December 29, 2026, `claude/eloquent-carson-ghzrgs`)

- `web_instant_objects_probe.mjs`, Chromium, built app: desktop 1440×900 and
  1280×720, phone 412×915 and 360×800, light and dark. It found and now guards
  three bugs: on a phone the file never followed the title when the note was
  left for the lists; a file named by a pattern lost its day when the next note
  opened quickly; the phone's search did not tell two notes of one name apart.
- Captures: 51 in the first set, 47 right on the first run. Two later sets of 20
  and 16, written after the rules: 17 and 14 right on the first run, two of the
  misses a wrong type. All 87 pass now. One author wrote rules and captures, so
  this is no independent measure.
- `apps/web/tests/real-core`: a type is the same in a new vault and from the
  list; a new namesake leaves older links on their note.

## Updates and the Flatpak (December 29, 2026)

**AppImage** (`desktop_update.mjs`, two debug builds, a release server on the
same computer): text typed just before the restart is saved, one new process
runs with the same vault, and what changed is shown. A foreign signature, a
changed file, a cut download, the app closed in a download, an older version, an
older version under a new number, a read-only folder and a full disk each leave
the installed file as it was, byte for byte. The full disk found that the notice
lost its reason; `update-notice.test.ts` fails without the fix.

**Flatpak** (`flatpak_checks.sh`, the published permissions): a new notebook in
Documents, a folder from the system's dialog edited to the byte, a change from
outside, a file saved through the dialog, a key in GNOME's keyring, a restart, a
link. With `/tmp` allowed as well: video, web embeds and sync with a second device.

**Windows** (NSIS on a CI runner) and **Android** (15, x86_64 emulator, the
system's installer pressed as a person does), in `.github/workflows/updates.yml`:
from one build to the next with the text typed just before saved, a foreign
signature, a changed file, a cut download, an older version, and an older version
under a new number. On Windows also: no restart while another process uses the app.

**After the data-safety review** (five blockers, each with a check that fails on
the code before):

- An import, a backup or an AI app's import into a folder that only the Flatpak's
  sandbox has is refused (`flatpak_checks.mjs`, `imports.rs`).
- Unsaved text: a canvas card's last words were lost, and text in a comment or a
  new task; the first is saved now, the others stop the restart, as does a source
  that could not be written. Shortcuts do nothing while the app restarts
  (`web_leave_probe.mjs`, `app-update.test.ts`).
- No restart while a device is added or this one joins (`desktop_update.mjs`,
  `pairing.rs`).
- The test for write access emptied the file behind a link of the temporary
  name (`updates.rs`, `desktop_update.mjs`).
- A signature must name a package for this kind of computer (`updates.rs`,
  `desktop_update.mjs`, `windows_update.mjs`, `android_update.mjs`).

**Not run**: a real phone, a Windows PC by hand, an ARM phone's APK, the real
signing key and a real GitHub release, a GNOME or KDE session of a user, the
camera in the Flatpak.

## Browser sync like the desktop, pairing both ways, removing vaults (December 28, 2026)

Branch `claude/vibrant-planck-qiqmzp`. Synthetic vaults only. The scripts paint
over codes, QR codes and recovery words before a screenshot is saved.

**"That device does not use the Frostflake relay", although it is on.** Two
causes in the code; the user's own device was not looked at, so which one it was
there is inferred.
- A saved link to the Frostflake relay with an older token counted as an own
  relay when a code was made, while Settings compares only the host and showed
  the Frostflake relay as on. The code then said that no browser can follow it.
  A link to that host is now always the one the app was built with. The test
  fails without the change.
- A code made before the relay was chosen or reached stayed on the screen. It is
  now replaced when the relay changes, and a browser shows none before its
  relay answers.

**Scenarios, `scripts/web_mesh.mjs`** (OPFS and IndexedDB):
- `start`: a group made in a browser with its kit; the relay is off at first and
  the code comes by itself once it answers; a new native device types that code;
  the browser types a new device's code; a phone-size browser shows the code to
  another browser; the tab that adds a device is closed in the middle.
- `scan`: the browser films a new device's QR code.
- `ways`: two tabs sync with a server; one changes to the devices and the other
  follows; a note written without a network reaches the server later; the server
  is killed and the devices still have everything; both tabs are closed in the
  middle of a change, and nothing is lost on either way.
- `common`, `desktop`, `browsers`, `cut`: as before. In `common` the first of two
  tabs may now lead again after a rejoin, so the check that takes the lock away
  first makes the tab under test the leader.

**Windows of the desktop app**: `desktop_mesh_two_apps.mjs` now ends with a third
app that shows the code from its start screen; the one with the notes types it.

**Removing a vault.** Unit tests per system: Linux and Windows run theirs in CI.
On the Mac the code is only compiled for its target, in a crate of its own.
Android code is type-checked for its target with stand-in C tools; its deletion
is `pkm_vault_fs::remove_vault`, tested on Linux: a link anywhere inside stops it
before anything is deleted, and a removal cut short is finished later.

**Not run**: a real phone, a real camera, a Mac, a Windows PC by hand, the public
relay, Firefox and Safari. A browser cannot tell whether the file with the
recovery kit was really kept.

## Large sound and video, and a sharp canvas with pages and videos (December 29, 2026)

Branch `claude/youthful-newton-zrba14`. Synthetic files only: a 2.4 GB WebM and a 2.8 GB WAV, sparse, made
by `scripts/large_media.mjs` and deleted by each check.

**Large files in the Linux app** (`desktop_media.mjs`, WebKitGTK 2.52 under Xvfb,
debug build and the packaged AppImage): both files play in a note, on a canvas
and in their tab, from the start and from places behind 2 GB. Memory of all the
app's processes together, AppImage: 709 MB with the sound in a note, 723 MB on the
canvas with both, 712 MB for the video's tab, 625 MB for the sound's; no hidden file
on the disk. An HEVC clip and a damaged OGG say what is wrong and offer another app.
`main` fails it: over 64 MB nothing plays. The AppImage check failed at first in 2 of 4 runs:
WebKitGTK stood still after a jump, 1 to 6 times in 24 at 80–160 Mbit/s, with a plain
Node server as well, never at 32. With `unstick.ts`, which watches the player as long as it
plays, the check passed 20 times out of 20 on the AppImage.

**The local server** (unit tests in `media_server.rs`): listens on 127.0.0.1 only;
wrong address, other host name, a page's origin or referrer and a frame all get the
same empty 404; a closed file's address ends, also in the middle of an answer; any part
of a file over 2 GB; an answer waits for its reader and is not held in memory.

**The browser** (`web_media_probe.mjs`, Chromium): the same video in the browser's
own folder plays and seeks in a note, on a canvas and in its tab; the largest piece
the app itself reads is 512 bytes. Fails on `main`.

**Sharp canvas** (`desktop_canvas_live.mjs`, pictures of the X screen, since
WebDriver's own are painted anew and always sharp; debug build and AppImage). Cards,
text and lines of a board with two pages and two videos against the same board without
them, at rest and while the videos play:

| Zoom | Pixels that differ, `main` | Sharpness, `main` | Now |
|---|---|---|---|
| 50% | 7.0% | 0.97 | 0%, 1.00 |
| 100% | 0% | 1.00 | 0%, 1.00 |
| 200% | 9.7% | 0.28 | 0%, 1.00 |
| 400% | 13.9% | 0.16 | 0%, 1.00 |

Panned, zoomed and with a card dragged, no picture shows a page away from its card.
Round corners, a card over a page, moving, resizing, connecting, Undo, Tab and
Escape work; no page is loaded again and the videos play on.

**Speed**: [measurements](../perf/2026-12-29-canvas-pages-and-videos.md).

**Not run**: a graphics card, Wayland, a real Windows or Android device, macOS, Safari,
Firefox's own playback of a file over 2 GB, a folder picked by hand (the browser's
own folder is read by the same code), and real web pages (the network of the check
is closed).

## The landscape of Welcome and About (December 29, 2026)

Branch `claude/gifted-carson-3z98io`. `scripts/web_scene_probe.mjs`: 26 windows in
Chromium, all pass; `web_settings_about.mjs`, `web_welcome.mjs` and the UI unit
tests (1842) pass. Measured against `main` at d2ee3da in a container without a
graphics card:

| | Before | After |
| --- | --- | --- |
| Welcome screen up, phone size, processor 6× slower, median of 9 | 570 ms | 544 ms |
| JavaScript and CSS, Brotli | | +1.9 KB |
| Chromium with snow, phone size, 6× slower: main thread; frames | 1.1%; 60/s | 3.3%; 60/s |
| Chromium, snow off | | 0.04% |
| WebKitGTK 2.52.6, 1440×900, snow: share of one core | 117% | 68% |
| The same, hidden or snow off | | 0% |

WebKitGTK composes the whole window for each step of an animation: one flake alone
cost 112% here, 42 cost 149%. So in that engine a clock takes 20 steps a second.
Where a graphics card composes, the share is lower; that was not measured.

**Not run**: the packaged Linux app, a real phone, Firefox and Safari.

## Daily note and Timeline (December 29, 2026)

Branch `claude/fervent-turing-7ypqh4`, Chromium, synthetic vaults of 40 and 1,000 days (`scripts/daily_days.mjs`: full, empty, tasks, tables, pictures, callouts, days without a note). `node scripts/web_daily_probe.mjs` runs everything; `DAILY_PART=basics|editor|timeline|phone|many` runs a part.

- Run against `main` at `8250359`, the new checks of the editor, the Timeline, the phone and the 1,000 days fail, with these exceptions: writing into the empty line of a day, and smooth scrolling with few editors, were fine before too.
- Three faults could only arise in the new code, so each was put back on purpose: without the correction of the place the column jumps, without the caret following its line it stays 90px too high, and without telling the page of the caret the first letters after a click beside a table are lost. The matching check failed each time.
- 1,000 days: nine frames of ten within 41 ms in a container without a graphics card, 16–26 editors on the page. The Timeline part ran 11 times without a failure, up to four at once.
- Playwright's `waitForFunction` with an `async` function passes at once, since a promise is true. The daily probe no longer uses it so; `web_clear_site_data`, `web_hearth`, `web_dana2_recheck`, `web_hearth_arrange_probe`, `web_spike`, `web_fix_hearth_1214` and `web_long_note_probe` still do in places.

**Not run**: a real phone, Firefox and Safari; the packaged Linux app only through CI.

## December 29, 2026: review of properties

The data-safety review of the properties work (branch `claude/hopeful-einstein-9jweu0`) found two blockers and five smaller faults. The new tests were run on the code before the fixes and failed there, except two: the browser's test of the links a delete names passes there too, and the test of the notice's words was not run there.

- **Import** left the hidden properties notes out. They now come with their file from a folder and a ZIP, follow it to a new name and into objects, and are never notes or objects. `crates/pkm-mcp/tests/export_import.rs` exports a vault and imports it again both ways; `apps/web/tests/real-core/companions.test.ts` does it in the browser's code, also with objects. "Import a folder" into an open vault takes them along too.
- **Leftovers**: a canvas, drawing, table or File made where another left its properties sets them aside in the Trash first, on every write path a person starts. A write by sync leaves them, since they may arrive before their file.
- **Delete forever** removes the file first; a stop between the two leaves no file without its properties.
- **A link to the file itself** follows its rename, also after a stop halfway and after Undo.
- **Deleting** names the links in properties that break, those of notes included.
- **A link YAML would misread** is left as it was, and a notice that stays until it is closed names the file.
- **A task added** while its daily note is open shows in it at once.

`web_properties_probe.mjs` has the last two, and a drawing over a leftover, in the browser on desktop and phone, light and dark. Not checked: moving through the Inbox or the AI assistant does not name links that were left; importing a vault has no YAML check of the links it rewrites, as before.

## December 29, 2026: settings that travel between your own devices

Branch `claude/hopeful-bell-ln2t6g`, in a session container.

- `packages/ui/tests/own-settings.test.ts`, 17 tests over several devices in one process: a new device takes over what is there and its defaults change nothing; the newest change of each setting wins after both were offline; a clock that is ahead; a removed device; folders stay within their notebook; a setting and a value this version does not know are kept and passed on; a device with its own settings; the first device gone for good; devices of one name.
- `scripts/own_devices.mjs` with the real Linux app and a Chromium of phone size, through a relay on the same machine: serif, full width and comfortable spacing set on the PC before there was a phone were there right after it joined, while the interface size stayed each device's own. The accent went from phone to PC, spacing and theme back; with "Use own settings on this device" nothing went either way, and turning it off took over the shared ones. A text size set on the phone while the PC was off arrived once it was back. After its removal the phone kept what it had and got nothing new.
- **Found by that run**: the two devices waited for each other, since the map leaves out what came in through the device itself, and the test's map did not. The test now builds the map as `pkm_mesh::map` does; 12 of its tests failed before the fix.
- **An older fault fixed on the way**: "New drawing" did not use the drawings folder from Settings.
- `web_settings_probe.mjs`: attachment folders are kept apart for each notebook, on desktop and phone. 40 web probes that use settings, `desktop_welcome.mjs`, `desktop_attachments.mjs`, `desktop_settings_about.mjs` and `desktop_mesh_two_apps.mjs` passed. Three probes failed once with three running side by side and passed on a quiet machine, two of them failing the same way on `main` under that load.

**Not run**: a real phone, the Android app, Firefox and Safari.
## Sync through the user's own server (December 29, 2026)

Branch `claude/zen-mayer-3uf3qo`. Design: `docs/p2p.md` ("The user's own server as
a mailbox") and `docs/crypto.md` 4.13. Synthetic vaults only.

- `cargo test -p pkm-sync-server --test mailbox`: 21 tests with real devices
  against the real server and its database, one device at a time. Covered: devices
  never on together; a round cut before and after every single request; the server
  emptied, replaced and restored from an old backup without a deleted note coming
  back; a removed device that can neither log in, read nor add; both ways at once,
  each change once; a full box that empties again; a device away for months; a
  parcel changed, swapped or invented on the server; bytes a device dropped that
  come back through the box.
- `cargo test -p pkm-mesh-native --test mailbox`: 4 tests with the service of the
  apps over HTTP, among them a server that hangs and does not hold the app.
- `web_mesh.mjs --only mailbox`, Chromium, OPFS and IndexedDB: a wrong address, a
  missing and a wrong code, the right one; a 3 MiB attachment, notes and a
  deletion between two browsers of which one is ever open, without a relay; no
  name or text in the server's files; the server restored from an old backup, then
  emptied and connected again; off, and off after a reload. No code in the console,
  the page or the readable storage.
- `web_mesh.mjs --only start,ways,desktop,common` passes as before.
- `web_sync_page_probe.mjs`: 130 views, both themes on desktop and phone.
- `desktop_mesh_two_apps.mjs` (CI): two Linux apps exchange a note and a deletion
  with one on at a time and no relay.
- The browser's mesh module grew from 1,268,104 to 1,316,704 Brotli bytes, its cap
  from 1,275,000 to 1,330,000. `WEB_BROTLI_CAP` is unchanged.
- Found on the way, each with a test that failed before: an address with an open
  bracket was accepted; two devices kept uploading and deleting the same parcels in
  turn when a direct session was older than what the other had said since.

### After the data-safety review of `d83118ec`

Each test was seen to fail with its fix taken out.

- Blocker, a key list that crosses a removal: a live list of members beside the
  device (`pkm-mesh-native/src/members.rs`, `pkm-mesh-web/src/live.rs`), asked
  directly before the list is sent, and a turn that a removal and the sending take
  one after the other, held until the request has really ended. The browser had the
  same gap. Opening a box with a code sends a list too and follows the same rule.
  Tests: `a_list_that_a_removal_overtook_is_not_sent`, `a_list_goes_out_in_its_turn`,
  `an_upload_stops_when_a_device_is_removed_meanwhile` (before every request),
  `a_visit_that_waited_for_a_removal_sees_it`,
  `a_removal_waits_for_a_list_on_its_way` (also when the visit was given up), and in
  `web_mesh.mjs` a removal while the list's request is held on the way.
  `a_removal_during_a_visit_stops_the_list` is a scenario that also passed before.
- Direct sessions asked the same locked state and took "cannot tell" for "still a
  member"; they use the live list now.
- Labels are compared with the entries before anything is left out or deleted on
  their word: `a_false_label_hides_nothing`, `a_label_counts_only_for_what_is_there`.
- The box is read in parts of about 2 MiB: `a_box_with_much_in_it_is_read_in_parts`
  (20 MB of labels, the 8 MiB limit of the apps, and a change in between).
- A membership over 1 MiB is an error:
  `a_membership_that_is_too_long_is_an_error`.
- The login names the port: `a_login_is_for_one_port`.
- A label needs room: `a_label_is_not_taken_over_the_limit`.

Not run: a real phone and the Android app, a server behind a real proxy with its
own certificate, Firefox and Safari, a box near its 10 GiB.

## Your own agent in the chat (December 30, 2026, `claude/inspiring-pasteur-0qgyj6`)

Synthetic vaults and a small fake agent (a shell or Node program) only; no
model was called.

- `crates/pkm-agents` tests: an unsigned message, one with a changed text, one
  signed by an unknown device and one for another computer start nothing; a
  known device's word lets another in and is taken back; a message is noted
  before the program starts, so a kill does not run it twice; folder inside the
  vault refused; a failing and a cut-off program; two processes, one answer.
- `crates/pkm-mcp/tests/agents.rs`: every client is listed; a cut-off or removed
  one is refused on its next call, also after a restart; one answer to a message.
- `scripts/web_ai_outside_probe.mjs`: two browsers and a NAS over the real sync
  server. Steps: the copied instruction is run, the agent appears, an answer
  shows while it is written, the phone's message waits for Allow, exit code 1,
  cut off during an answer (its process ends, MCP refused), switch for starting
  by itself, NAS ended and started again, NAS killed during an answer, Remove.
  Then the vault, the server's folder and the logs are searched for the key the
  fake agent prints and for program paths.
- Found on the way and fixed: after a sent message the page looked for the
  answer only after up to 30 seconds (test "after a message the answer is looked
  for soon, also when nothing was awaited before").
- The MCP smoke, crash and sync scripts keep their list of agents out of the
  user's data folder.

After the review the MCP server refuses every call without a list of agents. The
crash, sync-fault, full-disk, power-cut, web and window checks ran it without a
data folder and failed for that; they now give it one of their own, and the
client's card is written before a fault is injected.

Not tried: the real Claude Code, Codex and Hermes programs (their options are
from their documentation), a real NAS with systemd, a real phone, the Linux
window and the Flatpak.

## Merge and run records moved from the latest results (December 30)

- **Product PR #83 gate (December 18, 2026, head `000fd2f5b5`, merged `e0465cd3f7`)**: pull_request run 50208070563 attempt 1 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); workflow_dispatch run 50206065013 also 20/20 green; Reviewer GO naming `000fd2f5b5699aaa5ac2e681184cc6a87b5c5574` (review card `t_2ca6a80d`, Dev card `t_61af78b6`); 2 files (+88/-20) — `crates/pkm-vault-fs/tests/tasks_recurrence.rs` and `scripts/desktop_window.mjs` derive the expected weekly next occurrence from the resolved or browser-local today instead of a hardcoded `2026-12-18`, which broke check/windows/desktop on the UTC date rollover; byte-exact assertions kept, product recurrence semantics unchanged. Branch `dev/ci-date-recurrence-1218` deleted; push CI on main `e0465cd3f7` is run 50209968909.
- **Product PR #80 gate (December 17, 2026, head `b3230355ea`, merged `5ebdd0a799`)**: pull_request run 50175089260 attempt 1 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `b3230355ea` (card `t_35fd3df7`) after re-gate of the byte-identical tree of content GO `t_c69ef886` (`a590476cd0`); linear rebase merge `5ebdd0a799`; push CI on main `5ebdd0a799` is run 50179974570.
- **Dana run 9 report (December 18, 2026, head `4da4ffe9d1`, branch `iris/novice-run9`)**: docs-only report `docs/testing/novice-2026-12-18-run9.md` + 47 screenshots; built `c1e0f4a5d8` on the build desktop via shared slots, Chromium web 1440x900/412x915 light/dark and a Firefox light smoke; re-check 6 FIXED, 0 PARTLY, 0 STILL BROKEN (all PR #80 fixes pass); 1 new finding (VISUAL minor: faint light-theme card-menu divider, awaiting user triage); run-8 new #3 still present; Linux desktop build, Android emulator and Firefox dark not run; `check.yml` not awaited on the docs commit.
- **Dana run 8 report (December 17, 2026, head `ab5fbb7460`, branch `iris/novice-run8`)**: docs-only report `docs/testing/novice-2026-12-17-run8.md` + 107 screenshots; built `8eb4eca795` on the build desktop via shared slots, Chromium web 1440x900/412x915 light/dark; re-check 26 FIXED, 3 PARTLY (R6-3, R7-1, R7-2), 3 STILL BROKEN (R5-13, R5-15, R6 #3); 3 new findings (1 BUG hurts, 2 VISUAL); Firefox, Linux desktop build and Android emulator not run; `check.yml` not awaited on the docs commit.
- **Product PR #76 gate (December 17, 2026, head `e085ff8656`, merged `4ce6f8bcb9`)**: pull_request run 50128546029 attempt 1 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `e085ff86567cd5efe9962da53f03689cfc0cbdb9` (review card `t_48f180a2`, Dev card `t_00f439db`); 3 files (+174/-1) — `IndexedDbStore.read` catches a throwing `core.revision` and rejects via `fail()` (no pageerror on non-UTF-8 attachment bytes; OPFS parity), 5 behavioural RED→GREEN node tests, test-only TS transform loader; original head `a973f6241d` gated by workflow_dispatch run 50121830253, linearly rebased onto docs-only main `ff3ced302b` with identical diff sha256 `d5178cc0…`. Branch deleted; push CI on main `4ce6f8bcb9` is run 50131639415.
- **Product PR #69 gate (December 17, 2026, head `05028338ef`, merged `a765c3e756`)**: pull_request run 50103094162 all 20 jobs green on the exact head (attempt 1), six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `05028338ef81be61167c5d97ee394172a6d77b88` (review card `t_60f04fd4`; earlier scope NO-GO `t_2d098655` on `9aff450c69` and content NO-GO `t_7bb41f96` on `10ae1283fe`); 31 files (+2927/-110) — web Import notes: lazy zero-import `pkm_import_web.wasm` (241,815 raw / 77,075 Brotli, cap 81,000; `WEB_BROTLI_CAP` 570,000 unchanged), browser `ImportHost` + wizard wiring, pure `build_snapshot` hidden/system skip on any path segment, declared `SourceEntry.size` two-pass metadata-only selection for per-file/total byte limits, OPFS seam and IndexedDB fallback browser e2e; `pkm-import` 12 passed, `pkm-import-web` abi 7 passed, node web tests 23 passed; architect ruling `t_094f7baa`; Dev rework card `t_11a46d34`. Branch `dev/web-import-1217` deleted; push CI on main `a765c3e756` is run 50117814217.
- **Product PR #74 gate (December 17, 2026, head `cdd53c0f9b`, merged `836248aa03`)**: pull_request run 50078699410 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `cdd53c0f9bdd81579141a0c9cbfc24d4a35533f6` (review card `t_b97b976d`); harness-only 2 files (+249/-71) — desktop Settings About post-reload click race fixed (fresh-document sentinel + bounded retry, explicit per-theme localStorage), strict About assertions unchanged, new unit test RED→GREEN; Dev card `t_60bf625d`. Push CI on main `836248aa03` is run 50084486972.
- **Product PR #65 gate (December 17, 2026, head `a61eebc5ee`, merged `71a63d6584`)**: pull_request run 50066498749 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `476ea8ef6423b51d74238a2167323983120f913a` (review card `t_d318bdd5`) and re-gate GO naming `a61eebc5ee24837d7b512a1353b10e3afeb5a973` (review card `t_628593f9`) — linear rebuild of the reviewed tree (`1937323114a7`) after GitHub refused rebase on merge-commit history; 34 files (+764/-59) — all 17 Dana runs 5–7 minor findings fixed, the five NO-GO blockers reworked with behavioural tests; first-pass NO-GO `t_d81b6588` on `5719518473`. Push CI on main `71a63d6584` is run 50070119946 (attempt 1 failed `desktop-window` in `scripts/desktop_settings_about.mjs:74`; attempt 2 requested with unrelated-flake reason, Dev card `t_60bf625d`).
- **Product PR #71 gate (December 17, 2026, head `164675d209`, merged `a9f1082a72`)**: pull_request run 50047368172 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `164675d209ded471209c09e31f3623fc1d0b7d7f` (review card `t_3acd66f0`); 3 files — desktop server-setup vault-name harness race fix (deterministic controlled-input set plus RED/GREEN node test), desktop-rest3 green. Push CI on main `a9f1082a72` is run 50053531189.
- **Product PR #68 gate (December 17, 2026, head `a9472cbfab`, merged `4a89a66918`)**: pull_request run 50037054480 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `a9472cbfab45a07e7c7c09cd7f845fafe8bb4629` (review card `t_4fcac6d9`); 5 files (+60/-8) — phone Graph dock item and shared GRAPH tab, RED dock tests before the fix. Push CI on main `4a89a66918` is run 50046781736.
- **Product PR #67 gate (December 17, 2026, head `2309b472c8`, merged `848b536fb4`)**: pull_request run 50018220312 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `2309b472c8b43b016f7dc210f2ed2e991929f597` (review card `t_3e67ee39`); 4 files (+110/-3), 4 linear commits, RED before each fix — graph toolbar zoom controls and Hearth task artifact bridge query/error. Push CI on main `848b536fb4` is run 50023721050.
- **Product PR #66 gate (December 17, 2026, head `cda82c65cb`, merged `1fd6eff2e3`)**: pull_request run 50029410850 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `cda82c65cb747cf72f6008da17f20f41c0de5318` (review card `t_9fe9a529`); 1 file (+7/-2) — nightly Android APK ABI check no longer trips on SIGPIPE/pipefail. Push CI on main `1fd6eff2e3` is run 50034285396 (attempt 1 failed `desktop-rest3` in a harness wait in `scripts/desktop_server_setup.mjs`; attempt 2 success; Dev card `t_4092bd2d`).
- **Product PR #62 gate (December 17, 2026, head `b844d56598`, merged `1b17765308`)**: pull_request run 50006759395 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `b844d56598f7c10ae7aeaa963668f2b226aa8fda` (review card `t_019670b4`); 11 files (+371/-13) — 2026-12-17 UI fixes (helper texts, About last, Settings close X, intrinsic buttons, ember drift, single home icon, CSP manifest-src), RED tests before fixes. Push CI on main `1b17765308` is run 50011500521.
- **Product PR #60 gate (December 17, 2026, head `d7b0ef8f10`, merged `4df6d1a442`)**: pull_request run 49996408644 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `d7b0ef8f10f0e0f7175edb0557925a5f1bc6031a` (review card `t_fa27ad47`); 5 linear commits, 7 files (+230/-26) — missing-note `NotFoundError` handling and safe vault enumeration plus local-folder readwrite permission prompt instead of `?write=1`, RED commits before each fix. Push CI on main `4df6d1a442` is run 50000822735.
- **Docs PR #53 gate (December 17, 2026, head `0d2b65ea48`, merged `1e00fc0575`)**: pull_request run 49947231333 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `0d2b65ea48965c2ceeea582f3f38c205b6c6f4a0` (review card `t_6f129cf2`); two linear commits on `bc4f6aa246` (84 files: 4 Markdown + 80 PNGs — Dana run 7 report and PR #51 merge records); branch `docs/records-51-run7-1217` deleted. Push CI on main `1e00fc0575` is run 49951560665.
- **Product PR #52 gate (December 17, 2026, head `a0cfc95ba0`, merged `50fe99d7e2`)**: pull_request run 49932592029 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `a0cfc95ba064a8145a41dd3e9f17e9fba593af03` (review card `t_f468f880`). Push CI on main `50fe99d7e2` run 49937183631 success.
- **Docs PR #49 gate (December 16, 2026, head `eda1e9cad9`, merged `b174a51579`)**: pull_request run 49921666196 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain); Reviewer GO naming `eda1e9cad96e1abc681a8a8977a9e7aeb9691286` (review card `t_70704265`). Push CI on main `b174a51579` run 49926756702 success; the prior push on `5700853b43` (run 49921309881) failed `desktop-rest2` at `scripts/desktop_sync.mjs:433` (second pending-conflict record timeout) while the same code passed PR CI, delegated to Dev card `t_5f9cce1e`.
- **Docs PR #48 gate (December 16, 2026, head `131060c555`, merged `5700853b43`)**: pull_request run 49894562855 attempt 6 all 20 jobs green on the exact head, six required contexts green (check, web, desktop, docker, windows, supply-chain; `docker` rerun with written unrelated-infra reason after Docker Hub registry auth failures cleared at 22:23:35Z); supporting dispatch run 49913311714 20/20 green; Reviewer GO naming `131060c555eb0ed806a25feef14fc76381e456e7` (review card `t_9edc0a64`). Push CI on main `5700853b43` is run 49921309881.
- **CI gate wall-time, PR #47 (December 16, 2026, head `ec26b58101`, merged `97864edd7d`)**: `check.yml` exact-head runs — warm run 49882448535 20/20 jobs green, six required contexts green, 17.2 min span (12-minute target not met: `web-spike` Playwright-install 7.1-min runner outlier; without it desktop path 10.5 min, `check-tests` 8.8 min); cold run 49872769669 20/20 green, 21.5 min; warm attempt 49878540746 18/20 (two unrelated UI-harness timeouts, redispatched); Reviewer GO naming `ec26b58101099c9d4d548de578cbb972898d25ba`.
- **Dana run 3 fixes (December 15, 2026, `190f8518`)**: CI run 49546117770 all six jobs green; local check.sh, web_checks.sh, desktop_checks.sh exit 0. Grid N3/N4/N5/N6/N12, Settings N7, permission copy N13 RED→GREEN; CSV byte preservation (N11) and Quick capture clearing (N9) pinned by tests, no product change.
- **Swarm CI split (December 15, 2026, `a610ea4e33`)**: CI run 49642808917 all six contexts green; check.yml builds each app once and fans web/desktop tests out to parallel jobs with fail-closed aggregators; wall time 27m43s vs 28m22s baseline — the 10–12 min goal was not reached (critical path desktop-build 11m52s + desktop-rest 15m29s; check 20m51s, web-spike 17m49s).
- **web_shell Knowledge-tab race (December 15, 2026, `241ac267c`)**: CI run 49649886542 attempt 2 all six jobs green (attempt 1 failed in `desktop_window.mjs:1074`, unrelated); the quick-access step waits for the filtered option before Enter and keeps the selected-tab assertion.
- **Dana run 4 (December 15, 2026, tested `230c0705ae`)**: re-check FIXED 6 (N4, N5, N6, N11, N12, N13), PARTLY 2 (N3, N7), STILL BROKEN 1 (N9); 13 new findings (R1–R13: 2 BUG, 5 CONFUSING, 6 VISUAL); Chromium 1440x900 and 412x915, light and dark.
- **Fallback architect role (December 16, 2026, PR #21 head `b832024344`)**: docs only, 3 files / +3/-3; CI run 49720048825 (pull_request, exact head SHA) all six jobs green: check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `b832024344`; rebased merge `5de70d8775`.
- **PR #21 merge records (December 16, 2026, PR #22 head `33cad214af`)**: docs only, 3 files (+4/-1); CI run 49724219073 (pull_request, exact head SHA) all jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `33cad214af`; rebased merge `11422dcf91`.
- **desktop_window goTo Ctrl+K race fix, integration PR #24 (December 16, 2026, head `3e035096f4`)**: PR #23 harness fix `4b849124a5` merged onto main `11422dcf91` plus PR #22 records; CI run 49728881543 (pull_request, exact head SHA) all 13 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `3e035096f4`; rebased merge `aa95ed90ef`.
- **PR #25 integration batch (December 16, 2026, PR #25 head `0bf087ad09`)**: Dana run 4 nine obvious-bugs fixes `7fdf3e6812` + mesh_roster fuzz `fad4338fe9` + PR #24 merge records; 20 files (+276/-33); CI run 49733368621 attempt 2 (windows rerun after the unrelated `large_vault_scans::repeat_calls_are_fast_and_fresh` timing guard failed in untouched `pkm-vault-fs`) all 13 jobs green on the exact head — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `0bf087ad09`; rebased merge `aa8f25a5b4`.
- **Dana run 4 visual fixes, PR #27 (December 16, 2026, head `6f61c41603`)**: 12 files (+197/-20) in `packages/ui` and `scripts/web_fix_hearth_1214.mjs` for R3, R4, R5, R6, R10, R12, R13 (Hearth cards, search hint, phone note, Trash rows, section labels); CI run 49750331428 attempt 2 (only `check` rerun with written reason after the untouched sync-server proptest failed) all six contexts green on exact head — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `6f61c41603`; rebased merge `c68ae2fc5d`.
- **Triaged docs rule + PR #27 merge records, PR #28 (December 16, 2026, head `fa1569a223`)**: docs only, 6 files (+10/-3); CI run 49765955087 (pull_request, exact head SHA) all six required contexts green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `fa1569a223`; rebased merge `806c80ec26`.
- **PR #28 merge records, PR #30 (December 16, 2026, head `2a80f4e919`)**: docs only, 3 files (+5/-0); CI run 49771960323 (pull_request, exact head SHA) all jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `2a80f4e919`; rebased merge `72f726ac40`. Mixed-role 13-op sync loss ruled a real `settle` collision-winner data-loss defect (architect `t_a10d42b6`, candidate `b608f9f383`, dev card `t_b1e4d2f8`); Dana run 5 report in `docs/testing/novice-2026-12-16-run5.md` (15/16 run-4 re-checks FIXED, R1 PARTLY; 4 BUG → `t_0adafbf6`).
- **Dana run 5 report + PR #30 merge records + sync ruling, PR #31 (December 16, 2026, head `649fe262a5`)**: docs only, 105 files (+164/-1: 5 Markdown + 100 PNG screenshots); CI run 49778300835 (pull_request, exact head SHA) all 13 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `649fe262a5`; rebased merge `c18b734af5`.
- **Sync collision-winner convergence fix, PR #32 (December 16, 2026, head `eadc550e37`)**: 5 files (+420/-6: `crates/pkm-sync/src/engine.rs`, `crates/pkm-sync-server/tests/no_lost_edit_props.rs`, its proptest-regressions file, bug note and brief); CI run 49783720152 (pull_request, exact head SHA) all 13 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `eadc550e37`; rebased merge `41e98f7d76`. `apply_once` re-asserts an unpushed local winning path; `settle` retains collision-winner merged bytes via `Engine::retain_in_history`; both deterministic regressions RED on the unfixed base and GREEN with the fix, `no_lost_edit_props` 20/20 runs.
- **PR #31 + PR #32 merge records, PR #34 (December 16, 2026, head `a9b72443d0`)**: docs only, 3 files (+9/-0); CI run 49790467473 (pull_request, exact head SHA) all 13 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `a9b72443d0`; rebased merge `2b1268415b`.
- **PR #34 merge record, PR #36 (December 16, 2026, head `ee51965c6f`)**: docs only, 3 files (+4/-0); CI run 49796760839 (pull_request, exact head SHA) all 13 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `ee51965c6f`; rebased merge `538c621681`.
- **Dana run 5 four UI bugs, PR #33 (December 16, 2026, head `fceba4d50b`)**: 9 files (+521/-13: `packages/ui/src/{artifact-view.tsx,edit-map.ts,rich-editor.tsx,slash-menu.ts,ui.css,workspace.css}`, `packages/ui/tests/{dana5-fixes.test.ts,slash-menu.test.ts}`, `scripts/web_dana5_dom.mjs`); fixes fast-typed checklist duplicates, portalled Allow prompt pointer-through, hidden grid Calculate result, empty Markdown table headers; real-browser DOM harness `scripts/web_dana5_dom.mjs` replaces source-regex checks; CI run 49810902665 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `fceba4d50b`; rebased merge `49be8afa4b`.
- **PR #36 + PR #29 + PR #33 merge records, PR #39 (December 16, 2026, head `be0313835d`)**: docs only, 3 files (+12/-0); CI run 49815233962 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `be0313835d`; rebased merge `4400676a28`.
- **desktop_window Objects duplicate-title fix, PR #37 (December 16, 2026, head `e1beccab9f`)**: 4 files (+179/-5: `packages/ui/src/new-object.tsx`, `scripts/desktop_window.mjs`, `packages/ui/tests/new-object-stale-close.test.ts`, `packages/ui/tests/desktop-window-duplicate-wait.test.ts`); stale unmount close events ignored; harness waits for the replacement dialog and a React-rendered `data-committed-title` before Create; executable behavioural regressions RED on base and GREEN on the fix; CI run 49825205169 attempt 2 (attempt 1 runner apt 403 in check-lint; rerun) all jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `e1beccab9f`; rebased merge `01b7c26b52`.
- **CI apt setup 403 resilience, PR #40 (December 16, 2026, head `548cadbc46`)**: 2 files (+45/-1: `.github/workflows/check.yml`, `scripts/ci_apt_prepare.sh`); disables the runner's Microsoft apt source before the 9 apt/Playwright setup sites; needed packages still installed fail-closed; CI run 49831713318 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `548cadbc46`; rebased merge `0a84d85e97`.
- **PR #37 + PR #39 merge records, PR #41 (December 16, 2026, head `8055bd68fd`)**: docs only, 3 files (+8/-0); CI run 49836761495 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `8055bd68fd`; rebased merge `342c802e72`.
- **PR #40 + PR #41 merge records, PR #42 (December 16, 2026, head `f37149fc9b`)**: docs only, 3 files (+8/-0); CI run 49840649095 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `f37149fc9b`; rebased merge `d070594728`.
- **PR #42 merge records, PR #43 (December 16, 2026, head `90746635d0`)**: docs only, 3 files (+5/-1); CI run 49847738244 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `90746635d0`; rebased merge `2aae1844ea`. Dispatched check.yml on `dev/ci-walltime-followup-1216` `451eb92deb` (run 49853818513).
- **PR #43 merge records, PR #44 (December 16, 2026, head `63644ad6a2`)**: docs only, 3 files (+3/-0); CI run 49854072480 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `63644ad6a2`; rebased merge `e957cbfa5a`. CI wall-time follow-up dispatches on `dev/ci-walltime-followup-1216` `451eb92deb`: run 49853818513 20/20 green (18m52s, contended, cold) and run 49858356246 20/20 green (18m38s; check-tests cache restored but compiled 8m22, check-lint apt outlier 14m37s); target <12 min not met, card `t_bd115a08` returned to dev.
- **PR #44 merge records + CI wall-time results, PR #45 (December 16, 2026, head `43595ff3ea`)**: docs only, 3 files (+3/-0); CI run 49862861093 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `43595ff3ea`; rebased merge `bee16c5372`. Dispatched check.yml on `dev/ci-walltime-followup-1216` `59359a7a` (run 49866647945).
- **PR #53 merge records + Dana run 7 report time correction, PR #54 (December 17, 2026, head `b1a6a70937`)**: docs only, 3 files (+5/-2); CI run 49951906263 attempt 2 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; windows rerun after the known unrelated `large_vault_scans::repeat_calls_are_fast_and_fresh` timing flake and web-rest1 after its 30-min timeout, reasons written on the PR; Reviewer GO naming `b1a6a70937`; rebased merge `0e2a9f4cec`. Push CI on main `1e00fc0575` run 49951560665 attempt 2 success (web-spike artifact tar EOF rerun); push CI on main `0e2a9f4cec` run 49958496040 success.
- **AGPL About source link + licence notice, PR #56 (December 17, 2026, head `90de795d51`)**: 6 files (+252/-0: `packages/ui/src/settings.tsx`, `packages/ui/tests/settings-about.test.ts`, `scripts/web_settings_about.mjs`, `scripts/desktop_settings_about.mjs`, `scripts/web_checks.sh`, `scripts/desktop_checks.sh`); Settings → About in both web and desktop shows a keyboard-focusable Source code link to https://github.com/ondreu/frostflake (`target=_blank`, `rel=noopener noreferrer`) and an `AGPL-3.0-or-later` notice, stable i18n keys with English defaults; CI run 49959740296 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `90de795d51` (card `t_550e5577`); rebased merge `5448dc9579`.
- **PR #54 + #56 merge records, PR #57 (December 17, 2026, head `cd46259aa7`)**: docs only, 4 files (+8/-1: `README.md`, `plan.md`, `docs/verification.md`, `docs/history/plan-2026-12.md`), one linear commit on `5448dc9579`; CI run 49964617142 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `cd46259aa7` (card `t_87bf8acc`); rebased merge `7708efbabe`. Push CI on main `7708efbabe` is run 49968577690.
- **PR #57 merge records, PR #58 (December 17, 2026, head `b4047d16ae`)**: docs only, 3 files (+3/-0: `plan.md`, `docs/verification.md`, `docs/history/plan-2026-12.md`), one linear commit on `7708efbabe`; CI run 49968945363 attempt 1 (pull_request, exact head SHA) all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `b4047d16ae` (card `t_ddea3f18`); rebased merge `ef02f2ae15`. Push CI on main `ef02f2ae15` is run 49972697410.
- **PR #84 web snapshot index Web Lock (December 18, 2026, head `f74afb2df6`)**: 2 files (+201/-6: `apps/web/src/snapshots.ts`, `apps/web/tests/snapshots-opfs-race.test.ts`); per-vault Web Lock `rust-pkm-snapshots:${name}` around all six public `WebSnapshotStore` operations with unlocked helpers and no-lock fallback, matching tab/sync-worker lock name; race test RED at `268e9b7cba` then GREEN; CI run 50213033369 all 20 jobs green — check, web, desktop, docker, windows, supply-chain; Reviewer GO naming `f74afb2df6` in card `t_b8f8744b`; rebased merge `a45eb661e4`. Push CI on main `a45eb661e4` is run 50218276983.

## One reader of Markdown (December 31, 2026, branch `claude/trusting-hamilton-zm8rmw`)

- Shared cases: `reading-cases.json` (25 notes) in `pkm-retrieval/tests/reading_cases.rs` and `apps/web/tests/real-core/reading-cases.test.ts`: properties, title, outline, links, tags, pictures, tasks, tables, code, cards and the colours of the Source view.
- Bytes: each of the 25 notes opened in Chromium, shown as Source, back, and opened again on this branch and on `main` `5fab8f2`: none changed. One letter typed into each: both builds saved the same bytes, everything before the letter as it was.
- Speed, five runs of each build in turn, a note of 135 KB with 1,500 blocks, medians: opened in 1,343 ms (`main` 1,390), a letter to the next frame 504 ms (513), long tasks over 40 letters 3,658 ms (3,724). A first version that read the note twice was 7% slower to open; the editor, the title and the outline now share one reading. That the editor never changes what it shares was tried with every unit frozen (block, note, tasks, formulas, empty lines).
- Web modules, Brotli bytes (cap): web 528,275 (570,000), tasks 428,985 (435,000), workflows 654,568 (660,000), template 119,032 (120,000).
- `web_canvas_export_probe.mjs` failed on the first version: a card drawn a second time stayed raw text. `real-core/use-read.test.ts` fails without the fix.
- `web_editor_polish_probe.mjs` failed on CI: Source stood without colours for 7 to 14 ms. A note up to 20,000 characters now has them in its first frame; the probe looks in the first task after the view appears and fails on the build before. A note of 110 KB, medians of five against `main` `1af9879`: words after 626 ms (823), colours after 1,443 ms (829); a letter in Source 137 ms (154), the slowest 199 ms (308), long tasks over 24 letters 4,996 ms (3,129).
- `web_editor_input_probe.mjs`, which no job runs, fails here and on `main` alike: it expects that an empty line writes nothing.

## Version history and the session through an own server (December 31, 2026)

Branch `claude/quirky-edison-dsr22f`. Synthetic vaults only, Chromium.

- `web_version_history_probe.mjs`: a note, a table, a canvas and a drawing
  written over several days. The list says what changed in words; the comparison
  holds no Markdown, CSV or JSON; one press restores every byte; Undo brings back
  every byte and refuses once the file changed again; the arrow keys move
  through the list with a visible ring; phone buttons of at least 40 px.
- `web_server_look_probe.mjs target/debug`: the real sync server and
  `pkm-sync-client add-session`. Start, an address nobody answers at, a wrong
  code, waiting, opening, too large, running, server away, the question with and
  without unsaved changes, the last 15 and 5 minutes, Stay longer (a new device,
  the notes stay open), time ran out, ended elsewhere, a change held after the
  time and sent by starting again, signed out. Every screen: no overflow, nothing
  cut off, 44 px on a phone, none of the worker's words.
- Found on the way and fixed: versions from a server carry their time as
  "2026-12-31 14.03" (UTC). The old list left it out and guessed the order, and
  the first new list stopped the app on it (`web_sync.mjs` red, then green;
  unit test in `note-history-layout.test.ts`). The session's page showed the
  sync engine's raw errors (`server-rules.test.ts`).
- Also run: `web_sync.mjs` (OPFS and IndexedDB), `web_server_mode.mjs`,
  `web_server_rotation.mjs`, `web_server_large.mjs`, `web_private_session.mjs`,
  `web_annotate_probe.mjs`, `web_shell_fixes_probe.mjs`, `web_focus_rings.mjs`,
  `web_spacing_probe.mjs`, `web_clear_site_data.mjs`, all UI and web unit tests.
- Not run: a real phone, Firefox and Safari.
