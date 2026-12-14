# December 14, 2026 — web_sync second pending conflict

Severity: medium (CI flake and delayed conflict review, no lost edit).
Status: fixed.

## Evidence

`web` job 151509003902 of run 49247469895 on `a054eb90` ended with
`Error: timed out waiting for the second pending conflict` after 90 s. The
first conflict round in the same run passed. The exact string was not present
in the sampled `iris/agent-format-contract` web-job failures; those logs
failed on other checks (`web_offline` Reload button, a CSV-to-table render and
a Vite dependency scan).

`WebSync.notifyWrite()` returns without scheduling while
`status.state === "retrying"` (`apps/web/src/sync.ts`). The step called it
after the laptop had pushed, so it could not end the backoff it was waiting
out. The engine pushes local writes before pulling
(`crates/pkm-sync/src/engine.rs`): if the browser's own retry timer fires
before the laptop push, the browser's edit becomes the server's first version
and the conflict pends on the laptop. The browser then correctly has no
pending record to show. No path that deletes either edit was found; the record
lands on whichever device publishes second.

## Reproduction

`scripts/web_sync_conflict_loop.mjs` on the Bazzite desktop through
`scripts/run_heavy.sh --exclusive`, CPU throttle 6, 30 s timeout, 35 runs per
store and mode:

| mode | store | result |
| --- | --- | --- |
| old (shipped ordering, `notifyWrite`) | OPFS | 35 passed / 0 failed |
| fixed (settled backoff, `retryNow`) | OPFS | 35 passed / 0 failed |
| old | IndexedDB | 35 passed / 0 failed |
| fixed | IndexedDB | 35 passed / 0 failed |

The natural loop did not reproduce locally. This is reported as a non-result,
not as a reproduction: the CI log above is the direct evidence. The harness
also supports `--laptop-delay` to widen the publish race deliberately; that
control was queued behind other tasks' heavy slots when the final gate ran,
so its counts belong in the task report, not here.

## Fix

`scripts/web_sync.mjs` waits until `retry_in_seconds >= 4` before restarting
the server, pushes from the laptop, then calls `retryNow()` instead of
`notifyWrite()`. That ends the backoff only after the laptop version is on the
server, so the browser pulls it and records the conflict. The loop's `old`
mode keeps the shipped ordering as the before control; `fixed`
mirrors the shipped step. No assertion was relaxed.

## Documentation

`crates/pkm-objects/src/lib.rs` now describes `TypeSet` as the seed
generator's in-memory shape rather than a `.frostflake/types.json` object
store. `docs/objects.md` step 5 names the code's `<plural>/{{title}}.md`
path. The matching known-limitations entry was removed.
