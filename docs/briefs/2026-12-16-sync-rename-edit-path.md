/goal Fix sync convergence when an unpushed local rename+edit loses its path after a path collision

## Absolute limits (every role, every brief)
- Never delete the user's data. Never damage the machines.
- Never suspend, reboot or power off the user's machines; no Wake-on-LAN; never cut the network or Wi-Fi; no firewall, router, DNS or VPN changes. If a machine does not answer: stop, push, report.
- Never touch real disks; loop files only. Synthetic vaults only in tests.
- Tokens, keys, setup codes, recovery words and passphrases never appear in status, errors, logs, screenshots, UI or argv.
- No sudo without the user's approval. No paid model calls without the user's approval.
- If a command is refused by an approval gate or a deletion is blocked: do not retry or work around it; list it in the report.
- Stop or delete only processes and files your own task created.
- Heavy jobs only through `scripts/run_heavy.sh` with the shared slots (see Hardware). Never a private lock directory or another way around the slots.
- On the NAS and the build desktop, never touch the services, folders and ports the local operations file lists as the user's or Hermes's.

GOAL: After a device makes an unpushed rename+edit of a note while another device edits the old path and a third device creates a note at the new path, every device converges on the same note filename and no device reports converged with a silently unpushed local path. The failing seed `cc 05b4b4eea761cc998d85c9134f028ae5e09dfc459fb74b6013ac9ebb777e8cd5` and the eight-operation regression must pass.
AREA: sync engine state/scan path re-assertion
FILES: `crates/pkm-sync/src/engine.rs`, `crates/pkm-sync-server/tests/no_lost_edit_props.rs`, `crates/pkm-sync-server/tests/no_lost_edit_props.proptest-regressions`, `docs/bugs/2026-12-16-sync-rename-edit-convergence.md`
INTERFACES: `Engine::apply_once`, `Engine::scan`, `Engine::send` (`FileState`), `FileState` persistence in `crates/pkm-sync/src/engine.rs`
TESTS:
- Add failing-first deterministic test `three_device_rename_edit_collision_converges` to `no_lost_edit_props.rs` with the exact eight operations:
  `Edit { device: 0, slot: 1, token: 0 }; Edit { device: 1, slot: 0, token: 0 }; Sync { device: 1 }; Edit { device: 1, slot: 0, token: 0 }; Rename { device: 1, from: 0, to: 1 }; Sync { device: 2 }; Edit { device: 2, slot: 0, token: 1 }; Sync { device: 2 }` via `run(&ops, 3)`.
  It must fail on main at `device 1 disagrees on current files` before the fix and pass after.
- Pin the CI seed in `no_lost_edit_props.proptest-regressions`:
  `cc 05b4b4eea761cc998d85c9134f028ae5e09dfc459fb74b6013ac9ebb777e8cd5 # CI run 49750331428 (2026-12-16): three-device rename/edit collision divergence`
- Run the existing 3-device and 4-device properties and all pinned regressions.
- ROOT CAUSE for context: `apply_once` records a local winning path that differs from incoming `metadata.path` (`final_path = at`, `state.files[id].path = Note-1.md`) and relies on `scan` pushing merged bytes at that path. A later `settle` collision (another file `Y` at the same path) pends the local merged bytes and overwrites the replica with the winner's recorded revision, so `local revision == state revision`; `scan` then sees no change and never pushes the path. Devices stay split between `Note-0.md` and `Note-1.md` for the same `file_id`, and only one device holds a local pending record. See `docs/bugs/2026-12-16-sync-rename-edit-convergence.md` for the trace.
- FIX: in `apply_once`, reuse the existing `revive` re-assert flag: set it on the resulting `FileState` when `!deleted && final_path != metadata.path` (covers the unpushed-rename-vs-edit branch and the rename-vs-rename device-name win with an edit), and extend `revive`'s doc comment to record both meanings (tombstone survivor and unpushed local winning path). `scan` already emits `Change::Edit { file, parent: file.version, path: file.path }` when `file.revive` is true even if the local revision equals `file.revision`; keep that behavior, and `send` already clears `revive` when the push is accepted. Do not add a new persisted field, change conflict-copy naming or remove pending records. The last-writer path test in `apply_once` must set `final_path` as today before computing the flag.
- Verified candidate: setting `revive` when `!deleted && final_path != metadata.path` in `apply_once` made the eight-operation test and the pinned seed pass and the whole `no_lost_edit_props` suite green (7 passed, 1 ignored).
- Scenarios to run: the synthetic in-process three-device and four-device property (byte-token retention and exact file-map convergence), the pinned seed, all existing regression tests; no real vaults or recovery scenario needed for this test-side fix.
VERIFY: `scripts/run_heavy.sh --wait -- cargo test -p pkm-sync-server --test no_lost_edit_props` on the build desktop (and `cargo test -p pkm-sync --lib` if `FileState` changed), then push the branch and get check.yml 6/6 green on the final SHA containing origin/main.
DEADLINE: one working session; report earlier if blocked.
REPORT: branch and final SHA; changed files; RED output before fix and GREEN output after; scenarios run; CI run id and six job results; cleanup done.
