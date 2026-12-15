# Offline update notice and table-to-CSV conversion — 2026-12-14

Scope: `scripts/web_offline.mjs` intermittent timeout and the table-to-CSV
conversion step of bug hunt b. Synthetic vaults only; no user data touched.
Branch: `iris/offline-flake` from `origin/main` (`561400de`).

## 1. A concurrent service-worker update check was dropped (high, fixed)

CI evidence: run `49331792477`, `web` job `151823765981` (SHA `94e87d10`).
The OPFS pass passed; the IndexedDB pass timed out at `web_offline.mjs:127`
waiting for the `Reload` button after `FF_CHECK_UPDATE`. The cited job had no
downloadable log at investigation time (log endpoint returned 404 while the
job was still in progress), so the mechanism was established from the code
and reproduced in a local harness rather than from that log.

Root cause, product side: `apps/web/public/sw.js` used a boolean `checking`
guard and returned early when a check was already in flight. The page posts
one check on load and another on the `online` event (`apps/web/src/service-worker.ts`).
`context.setOffline(false)` in the harness fires that `online` event, so the
first check begins reading the *old* manifest; when the harness then changes
the manifest on disk and posts a second `FF_CHECK_UPDATE`, the worker drops
it. No further check is scheduled and the update banner never appears. A real
user whose build is deployed in that window is never told about the update.

Not a harness race in the sense of a missing registration: the harness waits
for an active worker and a committed cache before cutting the network, and
`registration.active ?? registration.installing` is a valid message target.
The concurrent messages are both legitimate product traffic.

Follow-up on the merge clue: gate SHA `94e87d10` was `10c4f188` +
`iris/bughunt-1214b` (`0304fed8`). I reproduced that merge on current
`origin/main` (`561400de` + `0304fed8`, scratch SHA `3e7eb743`) in an isolated
checkout and ran `web_offline.mjs` 30 times over both stores: 30/30 passed,
so the merge alone does not reproduce the failure locally. That branch's two
commits change CSV fence byte offsets, grid Ctrl+Z, Hearth bring-back and two
harnesses; none touch `sw.js`, registration or the update notice. Its added
`web_hearth` bring-back context lengthens the web job before `web_offline.mjs`
(the failing job reached it 24 minutes in), which widens the timing window
for the dropped check. The defect itself is in the worker and exists on main
too; the CI log is the direct symptom.

Fix: serialize checks through a promise chain instead of dropping them. Each
`FF_CHECK_UPDATE` gets a fresh manifest read after the earlier check finishes.

Failing-first test: `apps/web/tests/service-worker.test.ts` loads the real
`public/sw.js` in a small SW scope, overlaps two checks with the manifest
changing between them, and requires two manifest reads plus an
`FF_UPDATE_AVAILABLE` message. On the unmodified worker it failed with
`expected 1 to be 2` (only one read); after the fix it passes. The full node
suite passes (414 tests).

## 2. CRLF table-to-CSV conversion corrupted the attachment (medium, fixed)

Bug hunt b's probe could not reach the conversion button after `Add formula`
because it waited only for the table's unit wrapper; the `TableGrid` tool
button mounts inside a Tiptap NodeView one frame later. The harness now waits
for `[data-add-formula]` itself, then for the `Convert table` dialog.

Once reachable, a real byte bug appeared in the second conversion choice:
`convertTable` split the generated fence on `\n`. On a CRLF note the
attachment ended with a stray CR (`...Pump,6\r`) and the embed used LF while
the rest of the note used CRLF. The user's note no longer had uniform line
endings and the CSV file did not match the table bytes.

Fix: pure helpers `noteEol` and `csvFromTableFence` in `packages/ui/src/csv-fence.ts`
derive both the CSV body and the embed's line ending from the note. Failing-
first test: `packages/ui/tests/csv-convert.test.ts` imports those helpers and
failed on the unmodified tree with "does not provide an export named
`csvFromTableFence`"; it passes after the fix.

Harness: `scripts/web_spike.mjs` gained the `csv-convert` step (both choices,
exact note and attachment bytes, undo, CRLF, formula computed in the CSV
block), run on OPFS and IndexedDB. `scripts/desktop_csv_convert.mjs` drives the
same shared UI in the desktop window and is a step of `desktop_checks.sh`.
The desktop harness must launch its synthetic vault with `--allow-write`:
otherwise the app opens it read-only and correctly hides the writing tools
(the CI diagnostic showed the table mounted with no `Add formula` button).

Loop counts are reported in the delivery report, not here: only results that
have already been measured belong in the repository.

## 3. A conversion could not be undone (medium, fixed)

`TableGrid.convertTable` called `host.editNote` directly, outside the rich
editor's history, so Ctrl+Z left the CSV fence or embed in the note. CI proved
it on run `49345133754`'s predecessor (`49341269448`, web job
`151836905643`): the undo wait timed out with the fence still on disk.
Conversions now go through the editor's recorded-edit path; the same CI step
passed on `cb26b3df`.

## Status

- Finding 1: fixed, unit RED/GREEN verified, counted loops recorded in the report.
- Finding 2: fixed, unit RED/GREEN verified, browser and desktop harness steps added.
- Finding 3: fixed, CI RED then GREEN on the exact step.
