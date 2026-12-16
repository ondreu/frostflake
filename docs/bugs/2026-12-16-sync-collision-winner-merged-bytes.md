# Sync collision-winner pending record: merged local bytes never reach server history — 2026-12-16

Follow-up to the sync convergence RCA
(`docs/bugs/2026-12-16-sync-rename-edit-convergence.md`, branch
`arch/sync-nolostedit-1216`). At `c9033f98d7` (branch
`dev/sync-rename-edit-path`, the prescribed `revive` re-assert fix on
`aa8f25a5b4`) the original divergence case converges, but the clean full
`pkm-sync-server` suite is still flaky and can lose a saved edit.

## Verdict

**(b) Real `pkm-sync` data-loss defect in `Engine::settle`'s collision-winner
branch, not a test-model or oracle flaw.** The user's edit survives only as an
orphaned local base-store entry that no pending record names and no server
history holds; the vault on every device shows the winner's synced bytes.
The oracle accepts only current files, retained server history, or bytes
named by a live pending record; none of those contains the edit.

## Reproduction

Deterministic 13-operation case (three in-process synthetic devices, one real
`pkm-sync-server::Store`), shrunk from a generated failure on `c9033f98d7`
(`no_edit_is_lost_with_three_devices`):

```
Rename { device: 0, from: 2, to: 1 }
Edit { device: 0, slot: 1, token: 28442 }
Edit { device: 1, slot: 0, token: 33799 }
Sync { device: 1 }
Edit { device: 1, slot: 0, token: 27328 }
Rename { device: 1, from: 0, to: 1 }
Edit { device: 2, slot: 1, token: 60802 }
DropReply { device: 2 }
Sync { device: 2 }
Sync { device: 2 }
Edit { device: 2, slot: 0, token: 49132 }
Crash { device: 2 }
Sync { device: 2 }
```

On `c9033f98d7`, all three device views converge and `pending` is empty, but
the edit token `[27328]` is absent from the current views, from server
history and from every pending record; it exists only in `base_texts`
(`[33799]\n[27328]\n` and `[33799]\n[49132]\n[27328]\n`), which
`read_note_version` cannot reach without a pending record. The test panics at
`no_lost_edit_props.rs:769`:

```
edit [27328]
 was silently lost: revision eab3f582807ba075ce7317d0b3bdd3675004c441ba38d0e624e037ee53a081d3
```

On unmodified `aa8f25a5b4` the same case fails earlier, at
`device 1 disagrees on current files` (`no_lost_edit_props.rs:652`), because
the `revive` path re-assert was not yet present. The residual defect is
independent of the `revive` fix; the fix only exposed it by first repairing
convergence.

## Mechanism

`Engine::settle` (`crates/pkm-sync/src/engine.rs`) resolves two state entries
claiming one path deterministically. When the winner's path holds local bytes
`current` that equal neither the winner's recorded revision nor the loser's,
it takes the "locally edited bytes at a collision winner's path" arm:

1. `store.save_base(&current, &bytes)` keeps the local bytes in this device's
   local base store;
2. it inserts a `PendingRecord` for the winner file with
   `shown_revision = winner.revision`, `other_revision = current`;
3. it overwrites the replica at the winner's path with `winner.revision`'s
   synced bytes.

Unlike `Engine::merge_into`'s conflict arm, which also `transport.push`es the
losing side under the old head so the server keeps it as a retained (seq-0)
CAS-loser history version, this `settle` arm never pushes `current` bytes
anywhere. The only copy is the local base entry named by the pending record.

The pending record is transient by design: `refresh_shared` prunes every
local record whose `shown_revision` no longer equals the file's current head
revision (`file.revision != record.shown_revision`), and `send` removes a
record when a push supersedes or answers it. In the 13-operation case, the
re-assert push or a later edit moves the head past `shown_revision`; the
record clears. The `current` bytes are then:

- not in the replica (overwritten by the winner's bytes),
- not in server history (never pushed),
- not named by any pending record (the record was pruned),
- only in the local base store, which `read_note_version` consults only when
  a pending record names the revision.

This is silent data loss from the user's and every other device's point of
view: nothing on the note, no conflict prompt, no version to restore.

The design contract in `docs/sync-auto-merge.md` is that every pending
conflict holds both sides as versions (`server: the queued and the head
version ... so history always holds the loser`). `settle`'s branch violates
that contract for the local side.

## Fix design

Make `settle`'s collision-winner branch publish its local side to server
history before replacing the replica, mirroring the retained-loser push that
`merge_into` already performs:

- In the `Some(current)` (locally edited at a collision winner's path) arm of
  `Engine::settle`, after `store.save_base(&current, &bytes)`, call a new
  private helper `Engine::retain_in_history(winner_file, &winner.path,
  &current, &bytes)`.
- `retain_in_history`:
  1. reads `transport.heads()`; if the call fails or the file has no head,
     returns `Ok(())` (best effort, no behavior change for unknown files);
  2. seals `bytes` with `seal_content` under a fresh random `VersionId`,
     `file_id`, `self.keys.current_epoch()`;
  3. uploads each sealed blob with `transport.put_blob` (best effort);
  4. builds a `Version` with `parent: None`, `group: None`,
     `Content::Chunks { blobs }`, and metadata
     `path = winner.path`, `revision = current`, `size = bytes.len()`,
     `device = self.device.clone()`, `display_time_ms = self.now_ms`,
     sealed with `seal_metadata`;
  5. calls `transport.push(&Push::new(vec![version]))` and ignores the
     result.
- Because the file already has a head, `parent: None` deliberately makes the
  push a compare-and-swap loser: the server's `Store::push` answers
  `PushResult::Conflict` and stores the version at `seq = 0` as retained
  history (no head move, no sequence bump, no checkpoint to attest). Other
  devices can later fetch its bytes through `file_versions` /
  `read_note_version` as a real version in history. `Push::validate` accepts
  `parent: None` for `Content::Chunks` (it rejects only a parentless
  `Content::Inherit`).
- Keep the rest of the arm unchanged: the local base save stays as a local
  cache, the `PendingRecord` (shown = winner revision, other = `current`) is
  still published and pruned by the existing rules, and the replica is still
  overwritten with the winner's synced bytes. No state schema change, no
  change to `apply_once`, `scan`, `send` or `revive`.
- `Engine::merge_into`'s conflict arm keeps its existing retained-loser push
  (parent = old local head); no refactor is required for this fix.

`scan`/`send`/pending-record changes were considered and rejected as the
minimal fix: keeping records on re-assert pushes does not help (the record is
also pruned when any later head advances past `shown_revision`), and never
pruning would leave stale records that no longer describe the head. Making
the other side durable in server history is the contract every other pending
record already satisfies.

### Failing-first test

Add to `crates/pkm-sync-server/tests/no_lost_edit_props.rs`:

```rust
#[test]
fn collision_winner_merged_edit_is_kept() {
    let ops = [
        Op::Rename { device: 0, from: 2, to: 1 },
        Op::Edit { device: 0, slot: 1, token: 28442 },
        Op::Edit { device: 1, slot: 0, token: 33799 },
        Op::Sync { device: 1 },
        Op::Edit { device: 1, slot: 0, token: 27328 },
        Op::Rename { device: 1, from: 0, to: 1 },
        Op::Edit { device: 2, slot: 1, token: 60802 },
        Op::DropReply { device: 2 },
        Op::Sync { device: 2 },
        Op::Sync { device: 2 },
        Op::Edit { device: 2, slot: 0, token: 49132 },
        Op::Crash { device: 2 },
        Op::Sync { device: 2 },
    ];
    let kept = run(&ops, 3);
    assert!(
        kept.contains(&"[27328]\n".to_owned()),
        "merged collision-winner edit must be kept: {kept:?}"
    );
}
```

Expected RED on `c9033f98d7`: panics at `no_lost_edit_props.rs:769` with
`edit [27328] was silently lost`. Expected GREEN with the fix: the test
passes, `kept` contains `[27328]\n`, and the full suite (3-device and
4-device properties plus pinned regressions) passes.

## Validation (synthetic in-process three-device harness on the build desktop via `scripts/run_heavy.sh`)

Because `FileId::random()` per run can change which of two files created in
one round wins a path, the 13-operation case is not deterministic on its own
(the developer's 20x repeat on `c9033f98d7` passed 13 and failed 7, every
failure retaining `[27328]`). The regression test therefore repeats the
13-operation run 32 times; on `c9033f98d7` that loop failed in 3 of 3 process
runs (each reaching the first losing round), and with the fix it passed in
every run.

- RED, unfixed `c9033f98d7` engine with the 13-operation regression (single
  run, before adding the loop): `cargo test -p pkm-sync-server --test
  no_lost_edit_props collision_winner_merged_edit_is_kept -- --exact
  --nocapture` -> exit 101 at `no_lost_edit_props.rs:769`, `edit [27328] was
  silently lost: revision
  eab3f582807ba075ce7317d0b3bdd3675004c441ba38d0e624e037ee53a081d3`.
- RED, unfixed `c9033f98d7` engine with the 32-round regression: 3 of 3
  process runs failed (exit 101, same `[27328]` loss; first losing round in
  0.23-0.73 s).
- GREEN, candidate fix (this branch): the 32-round regression passed (3.40 s;
  3.54 s after `cargo fmt`); the full `no_lost_edit_props` suite (3-device and
  4-device properties, pinned regressions, the 32-round new test) passed 20 of
  20 process runs (`8 passed; 0 failed; 1 ignored` each).
- GREEN, candidate fix: `cargo test -p pkm-sync --lib` -> 27 passed, 0 failed.
- `cargo fmt --all -- --check` clean after formatting.
- Scenarios: synthetic in-memory replicas only; no real vault, external
  edit, byte-preservation or recovery run applies to this in-memory sync
  harness.
