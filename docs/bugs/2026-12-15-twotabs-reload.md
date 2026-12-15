# Intermittent two-tabs reload timeout — 2026-12-15

Scope: `scripts/web_drafts.mjs:227` in `twoTabsMerge`, failing twice in the
web job of gates `49409598896` (first attempt, web job `152080953577`) and
`49436195960` (first attempt, web job `152173686828`). Both reruns passed.
Synthetic browser vaults only; no user data touched.

## Symptom and evidence

Both first-attempt logs end with:

```
page.reload: Timeout 30000ms exceeded.
  - waiting for navigation until "load"
    at twoTabsMerge (scripts/web_drafts.mjs:227:14)
```

A focused loop of the same step reproduced it locally: 14 of 30 OPFS runs
timed out at that reload; 0 of 30 IndexedDB runs did. Event-level diagnostics
on the failing reload recorded only `dialog:beforeunload:` — no
`framenavigated`, no `domcontentloaded`, no `load`, no failed request. The
page stayed on the same URL with `readyState: complete`, the app script still
mounted and a controlling service worker (`controlled: true`), and no update
notice. The navigation never started; it was not a slow or failing load.

## Root cause: harness dialog policy, not the service worker

`openPage` handled every dialog with `dialog.dismiss()`. For a `beforeunload`
prompt, dismiss means "stay on the page", so Playwright's `page.reload()` never
navigated and waited for a `load` event that could not happen. The editor's
WEX-02 guard (`packages/ui/src/rich-editor.tsx:3533`) intentionally calls
`preventDefault()` when a draft is held but its store write has not landed;
`settleDrafts` checks the store, not the editor's `draftStored` flag, so that
guard can still be armed at a test-setup reload. The user-facing behaviour is
correct: a real user sees the prompt and chooses Leave, and the page loads.
A page that never loads for a real user was not observed: no navigation or
load event was ever initiated, and the old page remained complete.

The serialized update checks in `apps/web/public/sw.js` are unrelated: the
fetch handler never awaits the check chain, there is no `clients.claim` or
`skipWaiting`, and the diagnostic saw no worker update notice. The correlation
with gate c4 is timing: the slower/changed startup made the guard race visible
more often in the OPFS runs.

## Fix and failing-first test

`scripts/web_drafts_dialogs.mjs` centralises dialog policy: `beforeunload` is
accepted (the user's "Leave"), other dialogs are still recorded as errors and
dismissed. `scripts/web_drafts.mjs` uses it in `openPage`. The RED test
`apps/web/tests/web_drafts_dialogs.test.ts` failed on the unmodified tree
because the helper did not exist; it passes after the fix. Full node suite:
479/479.

Adding a bounded reload diagnostic to the harness reports page and worker
state on timeout instead of only the Playwright call log. The failing
assertion itself is unchanged.

## Counts

Before (unmodified harness): OPFS 16 pass / 14 fail of 30; IndexedDB 30 pass /
0 fail of 30. After (shipped harness): reported in the delivery report, not
here, so only already-measured results live in the repository.
