# Sync convergence: unpushed rename+edit path lost after a path collision — 2026-12-16

CI evidence: `check.yml` run `49750331428`, job `check` (153259916175) on
`6f61c41603bd4ecab167274f89975ed29204fc91` failed in the untouched
`pkm-sync-server` crate at `no_lost_edit_props.rs:652` (`device 1 disagrees
on current files`) with proptest seed
`cc 05b4b4eea761cc998d85c9134f028ae5e09dfc459fb74b6013ac9ebb777e8cd5`.
The tree was byte-identical to reviewed `034e290e78` and the failure is
deterministic: the property pins `now_ms` and uses in-process transports.

## Verdict

**(b) Real `pkm-sync` convergence defect, not a test-model / oracle flaw.**
It is not a timing bound and it is not a legacy conflict-copy naming case.
The engine itself produces two different filenames for the same `file_id`
on different devices and reports converged with no further work. No edit
token is lost, but the devices stay permanently diverged on the current
path of one note, and one device holds a local pending record the others
never see.

## Reproduction

Synthetic in-process vaults only (three devices, one real
`pkm-sync-server::Store`):

```
Edit { device: 0, slot: 1, token: 0 }
Edit { device: 1, slot: 0, token: 0 }
Sync { device: 1 }
Edit { device: 1, slot: 0, token: 0 }
Rename { device: 1, from: 0, to: 1 }
Sync { device: 2 }
Edit { device: 2, slot: 0, token: 1 }
Sync { device: 2 }
```

Both the explicit eight-operation test above and the pinned proptest seed
fail on unmodified `main` (`aa8f25a5b4`) with the same file maps:

- device 0: `{"Note-0.md": "[0]\n[1]\n", "Note-1 (2).md": "[0]\n"}`
- device 1: `{"Note-1.md": "[0]\n[1]\n", "Note-1 (2).md": "[0]\n"}`
- device 2: same as device 0
- device 1 additionally holds a `no_base` pending record at `Note-1.md`
  (`shown_revision` b841…, `other_revision` 1fd53…); devices 0 and 2 have
  no pending records.

The pinned seed `05b4b4ee…` fails `no_edit_is_lost_with_three_devices`
when added to `no_lost_edit_props.proptest-regressions` (exit 101, 8.31 s),
and the explicit eight-operation test fails identically (exit 101).

## Mechanism

Let `X` be the `file_id` created by device 1 for `Note-0.md` and `Y` the
separate `file_id` created by device 0 for `Note-1.md`.

1. Device 1 creates `X` at `Note-0.md` with `[0]\n` (revision `c14196f1`),
   then edits it to `[0]\n[0]\n` (`25a4c56e`) and renames it locally to
   `Note-1.md` before pushing again. Its local replica has only
   `Note-1.md`; sync state still records `X` at `Note-0.md` (`v77f597f4`,
   revision `c14196f1`).
2. Device 2 pulls `X`, edits it to `[0]\n[1]\n` (`b841bfd0`) and pushes
   `v79f6e397` at `Note-0.md`.
3. Device 0 creates a *different* file `Y` at `Note-1.md` with `[0]\n`
   (`v0565a9c8`) and pushes it.
4. In the settle rounds, device 1 pulls `v79f6e397` first. `apply_once`
   detects its unpushed rename (`in_flight = Some("Note-1.md")`) and
   `metadata.path == file.path` (`Note-0.md`): this is the "rename (ours,
   unpushed) versus incoming edit at the old path" branch. The trial merge
   is clean (`base [0]`, `ours [0][0]`, `theirs [0][1]` → `[0][1][0]`,
   revision `1fd53fe7`), so `merge_into` writes the merged bytes at
   `Note-1.md` and the branch sets `final_path = "Note-1.md"` because the
   merged bytes differ from the incoming revision. The state tail records
   `X` at `Note-1.md` with revision `b841bfd0` (`v79f6e397`,
   `pushed=false`). It relies on the next `scan` seeing local bytes
   `1fd53fe7 != b841bfd0` and pushing an edit at `Note-1.md`.
5. In the same pull, device 1 applies device 0's create of `Y` at
   `Note-1.md`. The local path is already tracked by `X`, so `apply_once`
   does not move it aside; sync state now has `X` and `Y` both claiming
   `Note-1.md`.
6. `settle` resolves the collision deterministically: `X` was created
   first and keeps `Note-1.md`; `Y` moves to `Note-1 (2).md`. For the
   winner `X`, `settle` sees local bytes (`1fd53fe7`, the clean merge from
   step 4) different from the winner's recorded revision (`b841bfd0`) and
   takes its "locally edited bytes at a collision winner's path" branch:
   it records a pending conflict (`shown b841bfd0`, `other 1fd53fe7`),
   saves `1fd53fe7` as a base, and overwrites the replica with the
   winner's bytes `b841bfd0`.
7. At `scan`, `X`'s state is `path=Note-1.md`, `revision=b841bfd0`, and the
   replica at `Note-1.md` is now also `b841bfd0`. `scan` only compares the
   local revision with `file.revision`, so it emits no change. `X`'s path
   override to `Note-1.md` was never pushed. Every later round reports
   converged.
8. Devices 0 and 2 never applied a version for `X` at `Note-1.md`; the
   server head for `X` remains `v79f6e397` at `Note-0.md`, so they keep `X`
   at `Note-0.md` and `Y` at `Note-1 (2).md`. Device 1 keeps `X` at
   `Note-1.md`. The pending record's other side (`1fd53fe7`) was never
   pushed to server history, so devices 0 and 2 cannot adopt it either.

`Note-1 (2).md` is the engine's own deterministic `free_numbered` path
collision sibling (`naming.rs`), not a legacy conflict copy. The harness
models only real user operations and the shared engine; the divergence is
in the engine's state/scan contract: a locally winning path recorded in
state must be re-asserted on the server even when a later collision/pending
step resets the local bytes to the recorded revision.

## Proposed fix

Track that a state entry's local path won over the incoming metadata path
and still needs to be pushed, and make `scan` re-assert it even when the
local revision equals the state revision.

- In `apply_once` (`crates/pkm-sync/src/engine.rs`), after the apply
  branches, when the recorded path is a local name that differs from
  `metadata.path` (the local rename/edit-wins branches, `!deleted`), mark
  the resulting `FileState` as needing a path re-assertion.
- `scan` already supports re-asserting a file whose revision matches
  (`revive`, introduced for tombstone survivors, SSS-10): it emits
  `Change::Edit { file, parent: file.version, path: file.path }`. Make the
  path-reassert marker trigger the same `Change::Edit` even after `settle`
  has overwritten local bytes with the recorded revision.
- Clear the marker when the push is accepted, like `revive` is cleared in
  `send` (`FileState { revive: false, .. }`).

Validated minimal patch: setting `revive` when
`!deleted && final_path != metadata.path` in `apply_once` (no new field).
With that change the eight-operation regression and the pinned seed pass;
the full `no_lost_edit_props` suite is green (7 passed, 1 ignored). A
dedicated `repath`/`path_pending` boolean on `FileState` is cleaner than
overloading `revive`; see the Dev brief
`docs/briefs/2026-12-16-sync-rename-edit-path.md`.

## Failing-first test

Add to `crates/pkm-sync-server/tests/no_lost_edit_props.rs` (and pin
`cc 05b4b4ee…` in `no_lost_edit_props.proptest-regressions`):

```rust
#[test]
fn three_device_rename_edit_collision_converges() {
    let ops = [
        Op::Edit { device: 0, slot: 1, token: 0 },
        Op::Edit { device: 1, slot: 0, token: 0 },
        Op::Sync { device: 1 },
        Op::Edit { device: 1, slot: 0, token: 0 },
        Op::Rename { device: 1, from: 0, to: 1 },
        Op::Sync { device: 2 },
        Op::Edit { device: 2, slot: 0, token: 1 },
        Op::Sync { device: 2 },
    ];
    let _ = run(&ops, 3);
}
```

On unmodified `main` it fails at `device 1 disagrees on current files`; with
the fix it passes and every non-discarded edit token is retained.

## Scenarios run

- Synthetic in-process three-device property with the pinned seed
  `cc 05b4b4ee…`: RED on unmodified `aa8f25a5b4` (`no_edit_is_lost_with_three_devices` failed, exit 101).
- Explicit eight-operation three-device regression: RED on unmodified
  `aa8f25a5b4`; GREEN with the candidate fix.
- Full `pkm-sync-server` `no_lost_edit_props` suite (3-device and 4-device
  properties plus all pinned regressions): GREEN with the candidate fix
  (7 passed, 1 ignored).
- No real vault, external-edit, byte-preservation or recovery scenario was
  run; these tests use synthetic in-memory replicas only.
