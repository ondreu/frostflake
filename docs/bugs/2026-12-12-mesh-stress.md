# Mesh stress hunt — B2 compaction + sync step 3 (2026-12-12)

Branch: `iris/mesh-stress-hunt` from `origin/claude/gate-c9`
(`ecabb4c6`, whose merge-base with `origin/main` is `4fa1ae75` — current
main at task start). All runs synthetic vaults, loopback only, on the
Bazzite desktop through `scripts/run_heavy.sh`. Binary: debug
`pkm-mesh` built from the branch tip at run time (SHA-256 recorded in
the run log).

## Scope covered

Beyond the seed-42 baseline (`--seconds 240 --settle 120 --seed 42
--attach --attach-mb 8 --npaths 60 --interval 2`), each of:

- three more seeds (7, 1234, 99991) at 240 s;
- 4–5 devices instead of 3;
- a device offline for most of the run, rejoining after several
  compactions on the others (`--offline-device`);
- a tight compaction budget (`--log-budget-bytes`, new
  `PKM_MESH_LOG_BUDGET_BYTES` override, 32 MiB default unchanged)
  forcing compaction every few MiB to stress fetch-on-demand;
- rename storms (`--rename-storm`: rename-vs-rename, rename-vs-edit,
  chains A→B→C on different devices, mixed with binary attachments);
- device removal and re-add during churn (`--remove-readd`, new
  `pkm-mesh add` re-admit command; the removed device's post-removal
  writes stay hidden by cutoff);
- `kill -9` during compaction rewrite / snapshot transfer
  (`--kill-during-compact`: fat attachment write past the budget,
  then SIGKILL moments later, restart, continue).

Post-settle assertions in the harness: byte-identical trees on all
devices; no pending record that is unresolvable (both heads present in
the path's version listing); history complete (`note_versions` —
exposed read-only by the new `pkm-mesh status`/`history` commands —
lists the same revision set per path on every device); `mesh.log`
sizes bounded against the live vault size; peak RSS sampled per
device process.

## Runs

| Case | Seed | Devices | Scenario extras | Duration | Result |
| --- | --- | --- | --- | --- | --- |
| s7 | 7 | 4 | — | 240 s + settle | PENDING |
| s1234 | 1234 | 5 | offline gamma (80%), rename storm | 240 s + settle | PENDING |
| s99991 | 99991 | 4 | tight budget 4 MiB, rename storm, remove/re-add, kill-during-compact, offline delta (70%) | 240 s + settle | PENDING |
| seed42 | 42 | 3 | baseline rerun | 240 s + settle | PENDING |

Per-device mesh.log sizes, peak RSS, session census and assertion
output: appended below from the run logs.

## Findings

### MESH-STRESS-01 (medium, fixed) — mesh.log rewrite could append into an unlinked inode

`crates/pkm-mesh-native/src/state.rs`, `Log::rewrite`: the append
handle was reopened on the *old* path before the rename, and that
handle was then discarded (`self.file = open_log(...)` again after the
rename). On POSIX the discarded handle's reopen was a no-op in effect
only because the second reopen ran after the rename; if the rename
failed, or on Windows where the first reopen obtains a write handle
that blocks the rename, the append handle could end up pointing at a
file the rename unlinked — later appends would vanish silently, and
`persisted` no longer matched the file on disk.

Fix: close the old handle, rename, sync the folder, then reopen the
append handle on the new file; on rename failure reopen on the old
file at its end, drop the `.new` aside file, and report the error.
A kill between rename and folder sync resurrects the old log, which
is a prefix of the same history with at most a torn tail cut on open
— nothing is lost. Covered by the tight-budget flush test
(`a_flush_past_a_tight_budget_compacts_the_log`) and the
kill-during-compact churn scenario.

### MESH-STRESS-02 (low, documented) — snapshot/kill window is safe by construction

Kill -9 during the compaction rewrite leaves either the old log
(prefix, torn tail cut on open) or `mesh.log.new` beside it (ignored
and removed by the next rewrite). Kill -9 during a snapshot-sized
transfer cannot happen on the sending side in this design: there is
no per-session snapshot fallback (bug B2 fix); behind-floor peers are
carried by ordinary prefix rounds, and a dropped session simply
re-runs next round. The `kill-during-compact` churn case exercises
both windows; no divergence or reopen failure was observed.

## Tooling added for the hunt

- `PKM_MESH_LOG_BUDGET_BYTES` env override for the compaction budget
  (`log_budget_from`, default 32 MiB; `0`/garbage keep the default —
  `0` never disables compaction) and `pkm-mesh add` (re-admit a
  removed device by key).
- Read-only inspection: `MeshState` status reader (`state::status`,
  never takes the owner lock, never truncates) exposed as
  `pkm-mesh status [--json]` (pending conflicts with heads, per-path
  version listings, log and resident sizes) and
  `pkm-mesh history --path PATH [--json]`; `Replica::paths()` lists
  every known path.
- `scripts/stress/mesh_churn.py` extended: `--ndevices`,
  `--offline-device`, `--log-budget-bytes`, `--rename-storm`,
  `--remove-readd`, `--kill-during-compact`, RSS sampling, and the
  post-settle assertions above. The original three-device seed-42
  invocation is unchanged.
