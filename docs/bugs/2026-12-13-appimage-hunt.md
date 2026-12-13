# Linux AppImage bug hunt — 2026-12-13 (nightly from 8d994a2)

## Scope and rules

Artifact: `frostflake-nightly-8d994a2-x86_64.AppImage` (release `nightly`, asset
873004792, sha256 `e449a96385c85deca72eb7ef4b0fbaef905d356b6fd6637dbcbabcf398ecdc68`).
Branch base: `origin/main` at `90d9fbb1a2ea2e3466a39978c39f5b94c108fd46`.

Every vault, config, log and recovery directory was synthetic and private. No
user data was opened or changed; no machine was rebooted, suspended or powered
off. No opencode subagents were used. The AppImage was extracted with
`--appimage-extract` and its `AppRun` was driven as the real application
payload through `tauri-driver` on Xvfb `:97` inside `localhost/pkm-a2-rig:1`,
launched on the Bazzite desktop (`B550M DS3H AC`) with
`scripts/run_heavy.sh --exclusive --wait -- scripts/desktop_rig.sh
scripts/appimage_hunt.sh`. The host FUSE device is absent in the Hermes
container, so the AppImage's own FUSE mount was not used; the same bundled
binary and frontend were exercised.

## Result: no new product bug in the exercised scenarios

All scenarios below passed on the published nightly build. Two earlier
findings were checked against the source and are already fixed on `main`, not
in this nightly: BUG-1 (`writeConfig` masked `read_only` as `sync_failed`,
`974573013b`) and the recovery-words textarea setter (`c2179f5114`).

| Scenario (beginner / power user) | Result | Evidence |
| --- | --- | --- |
| Create a vault from Welcome with starter content on and off; reopen | PASS | `desktop_welcome.mjs` and `desktop_create_vault.mjs EXTRA=1`, exit 0; reopened from Recent vaults, symlinked/non-ASCII/XDG parents, byte-exact vaults |
| Tags explorer + rename, Similar notes, semantic fallback | PASS | `desktop_tags_search.mjs`, exit 0; parent tag listed nested notes, preview renamed four notes with recovery id |
| Fast typing with Enter | PASS | 24 short bursts, editor and disk both held all 24 lines after settling and after a window restart (13.0 s) |
| Visual Mermaid edit + undo | PASS | one node line inserted, `file.replace(inserted,"") == source`, undo restored the exact source, external edit adopted by Reload without overwrite |
| Add task + tick a `.tasks` result | PASS | `add_task` wrote only `- [ ] Added task #task`; tick wrote `- [x] Hunt task #task [completion:: 2026-12-13]`; the query excluded the ticked task and kept the open one; every other byte unchanged |
| Apply detected conventions on an Obsidian-style vault | PASS | detection read-only, write refused while read-only, after confirmation Apply wrote only `.frostflake/conventions.json`; `Plan.md` (BOM+CRLF) and `.obsidian/daily-notes.json` byte-identical |
| External edit while a panel is open | PASS | one-byte append through a fresh revision left every external byte intact |
| Launch with stderr closed, and with stderr discarded | PASS | both launches reached the app and answered `worker_failed` with no panic text in the UI |
| Panic log after each run | See note | release AppImage disables the synthetic panic behind `cfg!(debug_assertions)`, so no `create_seed` panic log was produced; no real panic occurred in any scenario |

The last row is a test gap, not a product defect: `panic_worker` is a
debug-only hook. `scripts/desktop_panic_log.mjs` is therefore a debug-build
harness and was not run against the release AppImage; the AppImage probe
asserts the generic release answer instead. The private 0600 panic log path is
still covered by the `desktop` CI job on every commit.

## Recovery kit with a passphrase — not present in this nightly

`463aa4fa20 feat(sync): ask for the optional passphrase when restoring a kit`
is **not** an ancestor of `8d994a2`; the extracted AppImage bundle contains no
passphrase or recovery-kit restore strings. A synthetic passphrase kit cannot
be restored through this build because the feature is not in it. On
`origin/main` the same flow is exercised live by `scripts/desktop_server_setup.mjs`
(step 6: words + passphrase through Settings → Sync → Restore from recovery
kit, with an assertion that neither secret reaches the log). No new fix was
needed here.

## Harness findings (fixed in the committed harness, not product bugs)

- Setting both `PKM_BATCH_STATE` and `PKM_TEST_RECOVERY_STATE` is refused by
  `RecoverySession::open_session`; a probe wrapper must set exactly one.
- `ConventionsPanel` shows the Apply control only when the vault is writable;
  the check confirms editing first and then reopens Settings → Vault.
- A release build's synthetic `panic_worker` returns the generic
  `worker_failed` and writes no log; `desktop_appimage_hunt.mjs` accepts that
  documented posture.

Minimal repro for every scenario is the corresponding function in
`scripts/desktop_appimage_hunt.mjs` (or the named existing harness), run with
`scripts/appimage_hunt.sh` against the release artifact.

## Gate

CI is the accepted gate on the exact final SHA: all six `check.yml` jobs
(check, windows, docker, desktop, web, supply-chain) must be green. The final
SHA and per-job results are reported by the task handover; no commit follows
the gated SHA.

## Cleanup

The hunt's systemd unit, tauri-driver, Xvfb, podman container, extracted
AppImage, synthetic temp vaults, patch tarballs and this checkout's build
output on Bazzite were removed after the run. Only files created by this task
were deleted; no other checkout, target directory or user file was touched.
