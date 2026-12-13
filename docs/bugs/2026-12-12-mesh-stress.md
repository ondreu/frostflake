# Mesh stress hunt — B2 compaction + sync step 3 (2026-12-12)

Branch `iris/mesh-stress-hunt`, created from `origin/claude/gate-c9`
(`ecabb4c6`) and merged with `origin/main` before the gate (main is
`c7f2dc92`; MERGE_ALGORITHM resolved to 10, one above main's 9).
All runs used synthetic vaults on loopback on the Bazzite desktop
through `scripts/run_heavy.sh`. Final binary SHA-256 (first 16 hex):
`d463061c594f2e23a9a2f0675367f8d2`, debug `pkm-mesh` built from the
branch tip.

## Scope covered

Beyond the seed-42 churn baseline (240 s, settle 120 s, 8 MiB
attachments, 60 paths, 2 s interval), four 240 s scenarios:

- seeds 7 / 1234 / 99991 at 240 s;
- 4–5 devices instead of 3;
- a device offline for most of the run, rejoining after several
  compactions (`--offline-device`);
- tight compaction budget via `PKM_MESH_LOG_BUDGET_BYTES` (4 MiB in
  s99991; production default 32 MiB unchanged);
- rename storms (`--rename-storm`: rename-vs-rename, rename-vs-edit,
  chains A→B→C on different devices) mixed with binary attachments;
- device removal and re-add during churn (`--remove-readd`, new
  `pkm-mesh add` command);
- `kill -9` during compaction rewrite / snapshot transfer
  (`--kill-during-compact`).

Post-settle assertions: byte-identical trees on all devices, no
unresolvable pending records, equal per-path version counts
(`note_versions` via the new read-only `pkm-mesh status`/`history`),
bounded `mesh.log` against retained content, peak RSS sampled per
device, plus one-shot serve/sync probe rounds.

## Runs

All cases ran 240 s of churn plus up to 120 s of quiet settle. Log
sizes and peak RSS are per device (alpha/beta/gamma/delta/epsilon).

| Case | Seed | Devices | Scenario extras | Quiet-settle converged | Probe divergences | Log sizes (MiB) | Peak RSS (MiB) | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| s7 | 7 | 4 | rename-vs-edit churn, binary attachments | 65.3 s | 2 (`Notes/N4.md`, `Notes/N9.md`) | 624 / 532 / 550 / 645 | 1748 / 1834 / 1295 / 1848 | open finding MESH-STRESS-06 |
| s1234 | 1234 | 5 | offline gamma to 80%, rename storm | not within settle (57 paths); probe converges | 0 | 656 / 655 / 785 / 700 / 762 | 2229 / 2132 / 904 / 1198 / 2346 | clean after probe |
| s99991 | 99991 | 4 | 4 MiB budget, rename storm, remove/re-add, kill-during-compact, offline delta to 70% | not within settle (38 paths); probe leaves 1 | 1 (`Notes/N12.md`) | 759 / 723 / 759 / 525 | 1791 / 1017 / 1754 / 381 | open finding MESH-STRESS-06 |
| seed42 | 42 | 3 | baseline rerun | 65.4 s | 0 | 603 / 624 / 618 | 1765 / 1910 / 1329 | clean |

Session census (per case) showed routine `busy`, EOF and reset
failures with no `UnknownParent` reopen failures; devices kept
syncing after every kill/restart. `mesh.log` is ~2–3x resident
content (metadata + framing), and the bound assertion passed in all
four cases; the logs are large because unresolved binary conflicts
retain both 8 MiB sides by design, not because history is retained
forever (live vaults were 14–24 MiB).

## Findings

### MESH-STRESS-01 (medium, fixed) — log rewrite could append into an unlinked inode

`Log::rewrite` reopened the append handle on the old path before the
rename and discarded it. Fixed by closing the handle, renaming,
syncing the folder, then reopening on the new file; on rename
failure it reopens the old file at its end and reports the error.
Test: `a_flush_past_a_tight_budget_compacts_the_log` (state suite).

### MESH-STRESS-02 (low, documented) — kill window is safe by construction

A kill between the compaction rename and folder sync resurrects the
old log, a prefix of the same history with the torn tail cut on
open; a kill mid-transfer only costs one round and the session
re-runs. The `kill -9` scenario produced no reopen failure or
UnknownParent.

### MESH-STRESS-03 (high, fixed) — criss-cross merge base made identical logs show different files

Two devices settling a diamond concurrently create two joins with
identical bytes but different ids; the later heads' nearest common
ancestors are the two branches, and `merge_base` returned `None`
for multiple candidates. `resolve` then showed one head while a peer
that had settled the diamond showed the merged text. Fixed with a
deterministic virtual base (fold candidates in version-id order
against their shared base), deterministic head order in
`resolve`/`merge`/`conflict_live`, and retention/fetch of all nearest
bases, pair bases and ancestors of multi-head paths.
MERGE_ALGORITHM bumped 9 → 10 and the key-vectors pin updated.
Tests: `criss_cross_merge_base_dropped_on_one_device_still_merges_
identically`, `interleaved_two_author_history_reopens_after_
compaction`, `dropped_merge_base_yields_the_same_merged_view_as_a_
loaded_one`.

### MESH-STRESS-04 (high, fixed) — view depended on local content retention

Compaction replaced index and log cells with separate dropped cells,
so a re-sent entry resolved only one twin; `insert` likewise overwrote
a loaded log twin with a dropped index twin. The keep set retained
bases only for pending conflicts, so a cleanly merging pair's base
lost its bytes and reopen showed the first head. Fixed by sharing one
cell per version, resolving both twins, keeping every multi-head
set's bases, and wanting dropped ancestors on demand. Tests: the
three compaction tests named above plus
`a_compacted_log_reopens_with_membership_and_cutoffs`.

### MESH-STRESS-05 (medium, fixed) — unbounded mesh.log in a continuously running device

Auto-compaction lived only in `MeshState::flush`, which run rounds
never called; sessions append through `Save`, so a churning device
never compacted. Fixed by flushing once per service round under the
state lock (the existing >budget and >=2x-last-rewrite rule keeps
the rewrite amortized). Test: churn harness log-bound assertion;
service suite still 4/4 green.

### MESH-STRESS-06 (medium, fixed) — dropped merge base split one-shot views

Reproduced on `origin/main` (`765e8fc3`, MERGE_ALGORITHM 11) with the
deterministic case seed 7, 4 devices, 8 MiB attachments, 60 paths,
rename storm, 2 s interval, 240 s churn + 120 s settle and the three
one-shot serve/sync probe rounds. Quiet settle converged at 75.9 s;
probe round 0 then left `Notes/N1.md` and `Notes/N47.md` differing on
two of four devices, with identical per-path version counts on all
four, and rounds 1–2 did not repair it (`FINAL divergences=2`).
Forensics (`pkm-mesh status/history`, `all_entries_in_order()`):
every device held the same version ids and the same heads, but a
version needed as the **merge base** was digest-only (dropped by
compaction) on the devices showing the fallback side and loaded on
the device showing the merge. `Replica::resolve`/`conflict_live`
read base bytes through local content cells, so `merge()` returned
`None` on the dropper and `Some` on the holder: identical logs,
different vault bytes and different pending records. A version that
is not a head at compaction time becomes a merge base once a
concurrent head arrives, which is what the kill -9 restarts and the
one-shot probe arranged.

Fix: `Replica::keep_set` now keeps the bytes of every join version
(2+ parents) and a 16-deep ancestor window of text (`.md`) versions,
plus every tombstone's rename base. A later concurrent head therefore
finds its merge base resident on every device, while linear chains
and large attachments still compact to their heads, so the 4 KiB
budget smoke test and the `mesh.log` bound still hold. `MERGE_ALGORITHM` 11 → 12 with the key-vectors pin
updated; peers on the old algorithm refuse to sync instead of
merging differently. Tests:
`a_future_merge_base_dropped_by_compaction_does_not_split_the_view`
(RED before the fix: compacted replica showed only the fallback
side) and the full `pkm-mesh` suite; the seed-7 reproduction is
re-run after the fix and recorded in `docs/verification.md`.

## Tooling added

- `PKM_MESH_LOG_BUDGET_BYTES` override (`log_budget_from`, default
  32 MiB; `0`/garbage keep the default) and `pkm-mesh add`.
- Read-only `state::status` exposed as `pkm-mesh status [--json]`
  and `pkm-mesh history --path PATH [--json]`; `Replica::paths()`.
- Extended `scripts/stress/mesh_churn.py`: device count, offline
  window, budget, rename storm, remove/re-add, kill-during-compact,
  RSS, log-size/history assertions and divergent-path reporting.

## Gate

Final SHA: see `docs/verification.md` and the task report. Local
gates on the final code: compaction 12/12, key_vectors2 4/4, state
10/10, service 4/4, clippy `-D warnings` 0, build 0.
