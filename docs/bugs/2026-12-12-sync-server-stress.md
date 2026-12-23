# Server-path sync stress — 2026-12-12 (iris/sync-server-stress)

Seeded randomized stress (`scripts/stress/server_churn.py`) of the
server path (`pkm-sync` engine + `pkm-sync-server`) on top of
`origin/main` plus `iris/sync-step3` (0f79dbed, merged locally).
Three `pkm-sync-client --watch` devices against one real
`pkm-sync-server` on loopback, synthetic vaults only. Ops: creates,
disjoint appends, same-line overwrites, pure renames, rename+edit,
deletes, binary attachments 1–8 MiB, identical-copy creates,
mtime-skew touches, kind flips; plus offline stretches, server
restarts mid-churn, and `kill -9` of a device mid-pull. Clock skew:
the engine's `now_ms` is display-only by design (it never orders);
process-level skew is exercised via file mtimes, engine-level skew
via SSS-03. Seeds 1–3 × 240 s each, settle 120 s quiet, then
one-shot probes.

Result on the unfixed tree: all three seeds diverged and never
converged (seed 1: 32 divergent paths, counts 13/16/31; seed 2: 43
paths; seed 3: 19 paths). Two devices per seed wedged in a repeating
`{"error":"vault: note_exists (File exists (os error 17))"}` loop
with sync state stuck at 4–5 files while vaults accumulated
numbered collision copies. Four defects, each with a minimal
deterministic test in `crates/pkm-sync-server/tests/stress_minimal.rs`
(red first, then fixed; all 11 tests green after):

## SSS-02 — rename loses to a concurrent delete [fixed, high]

A rename that has not landed yet, racing a delete accepted first:
the pull treated the moved file as unedited (its revision still
matched) and deleted it at the new path; scan then never re-asserted
it. `rename_beats_a_concurrent_delete_either_order` (delete-first
order: Alpha ended with no file). Fix (`apply_once` tombstone arm +
state tail): a locally moved file survives the tombstone; the state
records it at its old path, alive, so the next scan re-asserts the
rename under the tombstone head; a survived edit likewise stays
alive at its path instead of resurfacing as an unrelated create.

## SSS-04 — rename-vs-rename with edits on both sides splits the file [fixed, high]

When both devices rename and edit, the first syncing device pushed
delete+create (scan attributes moves by exact revision; an edited
move matches nothing), producing two file ids for one note that
never reunite. `rename_vs_rename_with_edits_on_both_sides_converges`
(both push orders: both names present). Fixes: scan attributes a
lone missing file + lone unclaimed file as rename+edit (one edit
version at the new path); the pull's trial-merge attribution and the
rename-vs-rename branch now also fire for incoming rename+edit
versions, merging at the winning name.

## SSS-08 — remote rename onto a claimed path wedges the pull [fixed, high]

A remote rename whose target path is claimed by a different live
file made `apply_once` rename/write onto the occupied path; the
vault refused (`note_exists` / EEXIST), the error aborted the round
before any progress was saved, and every later round failed
identically — the process-level wedge behind all three seed
divergences. `a_remote_rename_onto_a_claimed_path_does_not_wedge`
(red: `Replica("Other.md changed")` on sync). Fix (`apply_once`
known-file branch): resolve the collision inline with the same
deterministic rule `settle` uses — the loser lands at its sibling
name (merged bytes, pending record path follows), the winner applies
normally after the occupant moves aside. A pure rename-vs-rename
(device-name rule) is not pre-empted; a triple collision (pure
rename-race onto a third file's path) still takes the wedge path
and is documented here as a residual.

## SSS-09 — untracked occupant at a rename target wedges the same way [fixed, high]

The SSS-08 guard only covered occupants that are live tracked
files. An untracked local file (or a deleted file's leftover) at the
rename target wedged identically — reproduced deterministically by
replaying a preserved wedged vault/state offline
(`vault: note_exists` on every round, state stuck at seq 7).
`a_remote_rename_onto_an_untracked_file_does_not_wedge`. Fix: any
occupant at the target that is not this file moves aside first —
tracked occupants via the deterministic settle rule, untracked
occupants under a free sibling name (the unknown-file branch's
existing pattern), then the version applies normally. After the
fix the preserved wedged state syncs cleanly (163 pulled,
converged).

## SSS-10 — tombstone survivor with matching bytes never re-asserts [fixed, high]

Seed 1 on the SSS-02/04/08/09 fixes converged everywhere except one
path: Alpha held `Notes/B.md` live (state `deleted=false`,
`pushed=false`, revision equal to the local bytes) while Beta/Gamma
held the same file id tombstoned — every device reporting
converged with no work. Cause: a file that survives an incoming
tombstone is recorded alive with the tombstone's metadata revision;
when the survivor's bytes equal that revision (deleter and survivor
hold identical bytes), scan sees no change and never re-asserts, so
the survivor keeps a file the server head says is deleted.
`an_edit_surviving_a_delete_with_identical_bytes_reasserts`. Fix: a
`revive` flag on the survived state entry; scan re-asserts flagged
files (edit under the tombstone head) even on revision match, and
the flag clears when the push lands.

## SSS-11 — collision sibling occupied by an untracked copy wedges the pull [fixed, high]

`settle` chooses deterministic sibling names from state paths only.
When the replica already held a file at that name (crash residue or a
copy from an earlier round), the loser rename failed with EEXIST and
the device wedged, minting further numbered copies each round (seed 3:
63 files vs 21 state records, applied stuck at 122).
`a_collision_sibling_held_by_an_untracked_copy_is_skipped` (red:
`Replica("Other (2).md changed")`). Fix: pick the sibling from the
replica listing's taken names (free_numbered) at both collision-rename
sites, so disk-occupied names are skipped.

## Driver bug — seed 2 divergence was a census race [fixed in driver]

Seed 2's 18 divergent paths grew during settle because the driver
crashed with FileNotFoundError while a live watcher renamed a file
between `os.walk` and `open`; the device trees were byte-identical
when the orphaned watchers later drained. The driver now skips
`.pkm-staging-*` crash residue, tolerates vanishing files, and needs
two consecutive clean censuses.

## SSS-01/03/05/06/07 — investigated, no defect [documented]

A copied file does not resurrect a deleted file's identity;
clock skew does not change merge outcome; a cleanly merging new
note is not mistaken for a rename; independent creations with a
numbered sibling converge. Tests pin each behaviour.

## Verification

- Unfixed: seeds 1/2/3 × 240 s all `ok=False`, exit 1 (logs in the
  task report).
- Fixed binaries: seeds 1/2/3 × 240 s re-run (see report for
  outcomes); `cargo test -p pkm-sync -p pkm-sync-server
  -p pkm-sync-native` green on the build desktop through
  `scripts/run_heavy.sh`, including the 27 existing engine tests.
- History/pending assertions beyond byte convergence are covered by
  the engine tests (`list_note_versions` in the rename tests,
  pending-record assertions in SSS-02/04/08); the process driver
  asserts converged one-shot rounds, which requires an empty work
  queue but cannot read pending records through the CLI.
