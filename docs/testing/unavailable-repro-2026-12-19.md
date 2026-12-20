# Long-session "browser file is temporarily unavailable" reproduction (2026-12-19)

Scope: reproduce and measure only. No product code was changed. Probe:
`scripts/web_long_session_probe.mjs` (Playwright Chromium, persistent profile in a
temp dir so OPFS is on disk, production `apps/web/dist` served like
`scripts/web_ui_slice2.mjs`, viewport 1440x900).

## Method

Each run creates a browser notebook with the app's own starter notes through the
welcome UI (14 files, OPFS confirmed from `pkmSpike.store.kind`), then loops for
12 minutes: opens notes, types into the editor (autosave), switches Explorer
Files/Objects, opens Hearth, Tasks and Bases/Views, creates a note, renames a
note, drags a note to a folder, and idles 60 s every five cycles. An init script
wraps every `window.pkmSpike.store` and `.host` method and records rejections
with site, elapsed time, real name, message with paths redacted to their
lengths, and a redacted stack. A separate DOM watcher timestamps the first
appearance of "A browser file is temporarily unavailable" and "Could not
refresh the file list". Diagnostics go to the run console and to
`test-results/unavailable-repro/<tag>.json` / `<tag>.events.jsonl`; nothing is
injected into the visible UI.

Measured builds (production bundles built at the exact SHAs):

- base: `019cc0e922cc6e850b8543f1671fd3c956b4ec1b` (`origin/dev/web-listing-swap-1219`, PR #119, skips Chromium `.crswap` swap files in listings).
- comparison: `425674dfe5765c97a6f52e848da2b8d3b00f224b` (`origin/main` at the time of the user report and of this measurement, the live `app.frostflake.dev` build).

## Results

| Build | Run | Duration | Cycles / idles | "temporarily unavailable" | "Could not refresh" | Reproduced |
| --- | --- | --- | --- | --- | --- | --- |
| 019cc0e9 | base-run1 | 723 s | 52 / 8 | not seen | not seen | no |
| 019cc0e9 | base-run2 | 723 s | 52 / 8 | not seen | not seen | no |
| 425674df | main-run1 | 728 s | 52 / 8 | not seen | not seen | no |
| 425674df | main-run2 | 727 s | 52 / 8 | not seen | not seen | no |

Time to first occurrence: none in any of the four runs. The instrumented
failures were `NotFoundError@store.parent` (speculative reads of absent paths),
a few shaped host failures (`host.readNote`, `host.createNote`,
`host.objectTypes`, `host.queryBase`), and no `NotReadableError` and no failed
`host.listFolder`. No page errors occurred. Background work observed: the
`ff:vault:sync-start` and `ff:vault:conflicts-start` marks ~0.76 s after boot
and a worker created at ~0.63 s.

Conclusion: the reported sentence did not reproduce under this 12-minute
normal-use sequence on either build. The difference between the builds is
nevertheless visible in a targeted OPFS check described below.

## Call chain identified from the code and the targeted check

The user-visible sentence comes from note reads, not from a failed Explorer
listing:

- `apps/web/src/browser-host.ts:651-667` (`readNote`) calls
  `noteReadFailure`, whose `HOST_UNAVAILABLE_MESSAGE` is emitted at
  `apps/web/src/note-open.ts:47`. A failed Explorer refresh instead renders
  "Could not refresh the file list. Try again." from
  `packages/ui/src/explorer-model.ts:205`, called from
  `packages/ui/src/explorer.tsx:130` via `failedListing`.
- The detail "Error at host.listFolder" is built at
  `packages/ui/src/explorer-model.ts:202`: `browserErrorName` (`:157-161`)
  returns "Error" for a shaped host failure because that object has no `name`.
  `browserHost` returns a `shapeHost` proxy (`apps/web/src/browser-host.ts:2765`);
  `shapeHostError` (`:88-100`, proxy at `:103-119`) converts a raw store
  DOMException into `{kind:"failed", code:"host_unavailable", message:
  HOST_UNAVAILABLE_MESSAGE, detail:"NotReadableError at listFolder"}`. The real
  name and call site stay in the console/detail field, never in status text.
- On 425674df, `OpfsStore.list()` (`apps/web/src/storage.ts:176-179`) lists via
  `visibleFiles` (`apps/web/src/note-open.ts:150-166`), which calls `getFile()`
  on every OPFS entry. Chromium keeps an open `createWritable` staged in a
  sibling `.crswap` file; reading that entry throws `NotReadableError`, so one
  note being written can fail a whole listing and a subsequent note read.
  On 019cc0e9 the same method uses names-only `visiblePaths`
  (`apps/web/src/storage.ts:177-180`, `apps/web/src/note-open.ts:187-197`) and
  every walk skips `.crswap`, which is the difference the targeted check
  exercises.

Targeted OPFS check (existing `scripts/web_unavailable_probe.mjs`, one run,
clean copy from the base branch, both builds): with a held writable in a small
synthetic vault the base build reported `store.list:"ok",
host.listFolder:"ok"`; the 425674df build exposed the staged swap file in the
listing (`store.list:"swap-listed"`) and failed the probe's assertion. The
stock 425674df copy of that probe also reported `NotReadableError` and
`host.listFolder:"Error"`, but its injected `NotReadableError` is still
installed at that point, so that result is contaminated and is **not** counted
as a reproduction. A separate simple held-writable check (one 1 MB note) passed
on both bundles. The raw `NotReadableError` name and stack from the user's
session were therefore not captured by a clean run; the name in the chain below
is the code path's expected DOMException, not a measured value.

## Proposed fix

Apply 019cc0e9's names-only OPFS listing to the live build: `OpfsStore.list()`
should use `visiblePaths` rather than reading every file, and every OPFS walk
should skip Chromium's `.crswap` staging files so an in-flight autosave cannot
turn a whole Explorer listing or note read into `host_unavailable`. Keep the
real DOMException name and call site only in the safe detail/console channel,
so the visible sentence stays the stable plain-English one.

## Runs, scenarios, cleanup

- Runs: four 12-minute Chromium runs at 1440x900 through
  `scripts/run_heavy.sh --exclusive --wait`; two per build, persistent profile,
  synthetic OPFS notebook, no real vault or real disk. Evidence:
  `test-results/unavailable-repro/{base,main}-run{1,2}.json` and `.events.jsonl`
  in the two measured desktop checkouts.
- Scenarios run: notebook creation with starter notes, note open, editor typing
  with autosave, Explorer Files/Objects, Hearth, Tasks, Bases/Views, note
  create (UI with a host fallback), rename, drag-to-folder move, 60 s idles,
  host/store rejection instrumentation, DOM phrase watch, sync/conflict marks.
- Not run: Firefox/WebKit, phone viewport, IndexedDB store, sync-server traffic
  (no server configured), real user vault. Some individual UI steps timed out
  on drifting selectors and were recorded as step failures (22 per base run,
  23 per main run); the loop still continued and wrote through the host fallback.
- Builds: both bundles built through `scripts/run_heavy.sh --wait`; the desktop
  checkouts `unavail-repro-base-1219` and `unavail-repro-main-1219` are my own.
- Cleanup: removed my own desktop build output (`$FF_ROOT/target/unavail-repro-base-1219-960d0f572bb1`, 363 MB, and `$FF_ROOT/target/unavail-repro-main-1219-0559ffd5547b`, 4 KB) and the launcher/proof scripts under `/tmp`; no process held those targets. The two checkouts and their `test-results/unavailable-repro` evidence (12 MB / 9.4 MB) were kept. Desktop free space after cleanup: Data disk 60 GiB, `/var/home` 57 GiB.
- Refused commands: none.
