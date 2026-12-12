# Web explore 2 — V9 UI from nightly 680828f — 2026-12-12

Scope: the V9 web app published in `frostflake-nightly-680828f-web.zip`
(downloaded from the `nightly` release through the GitHub REST API with
`Accept: application/octet-stream`; 6.7 MB, 305 entries, V9 workspace-tab
strings present in its JS bundle). Branch `iris/web-explore-2` was created
from current `origin/main` (`3396862b28`) and pushed before any changes.
Synthetic vaults only; no user notes were opened. No opencode subagents.

Execution constraint: `~/bin/frostflake-nas-build.sh true` refused the job
(`desktop port 22 answers`), so no browser or Playwright process was run on
the NAS. Browser coverage below runs in the six-job GitHub CI `web` job via
`scripts/web_checks.sh`; unit/ABI coverage runs in the `check` job.

## Findings

### WEX2V9-01 — Rename silently truncates a dotted title [HIGH, fixed]

- Files: `apps/web/src/browser-host.ts` `renameNote`, and the identical code
  in `apps/desktop/src/tauri-host.ts` `renameNote`.
- Root cause: `newTitle.trim().replace(/\.[^./]*$/, "").trim()` treats any
  trailing dot segment as a file extension. A title such as `Version 2.0`
  becomes `Version 2`; `Dotted v1.0` becomes `Dotted v1`. The host then
  calls `moveNote`, which rewrites every inbound link to the truncated title
  — the note and its links change name without the user asking.
- Minimal reproduction (web CI, synthetic vault): create `Archive/Dotted v1.0.md`
  and a linker note containing `See [[Dotted v1.0]].`; call
  `host.renameNote({ path: "Archive/Dotted v1.0.md", newTitle: "Dotted v2.0" })`.
  Before the fix the result path is `Archive/Dotted v2.md` and the link becomes
  `See [[Dotted v2]].`.
- Fix: strip only a trailing extension equal to the source note's extension
  (case-insensitive), drop trailing dots only, and refuse titles starting
  with `.` so a rename cannot hide a note in a hidden folder. Both hosts
  changed identically.
- Test: `scripts/web_spike.mjs` scenario `renameDelete`, assertions
  `the dotted title survives the rename`, `inbound links use the exact new
  title`, `an explicit extension is not doubled`, `a hidden-file title is
  refused`. CI red (run `49009481748`, web job): expected
  `Archive/Dotted v2.0.md`, actual `Archive/Dotted v2.md`.

### WEX2V9-02 — Custom organization sliders/presets [documented, no web repro]

- The reported desktop error `The app could not finish that step. Try again.`
  (`worker_failed` in `apps/desktop/src-tauri/src/lib.rs`, i.e. a panicked
  background task) and the earlier unsuccessful desktop reproduction are
  recorded in `plan.md` (status 2026-12-12 evening). The nightly web bundle
  contains no such string; a web failure would surface through the welcome
  form's `role=alert` instead.
- Reproduction added to `scripts/web_welcome.mjs` (scenario 10): for each of
  the four presets, set folders/structure sliders to extreme values
  (`0/0`, `3/3`, `0/3`, `3/0`), create a vault, and assert that no error
  appears and the stored profile keeps the exact preset and both levels.
  This exercises the web equivalent with Playwright in the CI `web` job.
- Status: no web reproduction. The live nightly probe (below) created a
  vault with PARA at 3/3 with no error and the stored profile
  `{preset: "para", nesting: 3, structure: 3}`; the CI `web` job now checks
  all four presets with extreme slider values. No code change was needed on
  the web path. The desktop panic report remains open for stderr evidence.

### WEX2V9-03 — Rename is a host API, not a V9 UI gesture [LOW, documented]

- `renameNote` is declared in `packages/ui/src/host.ts` and implemented by
  both hosts, but no V9 component calls it; rename/move through the UI goes
  through other commands. The high-severity bug above is therefore reachable
  from API clients (and the desktop host) rather than a visible V9 button.
  No UI change attempted in this hunt.

## Live nightly browser probe (Bazzite, `run_heavy.sh --exclusive --wait`)

The extracted nightly web.zip was served on loopback and driven with
Playwright in Chromium on a synthetic OPFS vault. No NAS browser process was
used. Results (`scripts/web_explore2_v9_nightly_probe.mjs`, not committed):

- welcome with "Customize organization" moved to PARA 3/3: no alert,
  profile stored exactly; this is the web counterpart of the slider report.
- synthetic notes `Research/Alpha.md` and `Research/Beta.md`; opened Alpha
  via Ctrl+K and typed `FASTTYPE123` with 1 ms delay: bytes present after
  autosave, no page errors.
- backlinks: opening Alpha shows `BACKLINKS 1 Beta Research` (an earlier
  false negative came from a case-sensitive text check).
- Tasks tab: shows the vault's two open tasks (the seeded `#task` items);
  a synthetic `#probe-task` does not match that view's filter, so the
  earlier "no tasks" observation was a filter mismatch, not a bug.
- deep search via Ctrl+K found `Research/Beta.md` and `Research/Alpha.md`.
- rename on the nightly build: `Research/Beta.md`, new title `Beta v2.0`
  produced `Research/Beta v2.md` and rewrote the link to `[[Beta v2]]`
  — the live confirmation of WEX2V9-01 on the published build.
- Settings theme Dark/Light switched `document.documentElement.dataset.theme`.
- Phone viewport 412x915: zero horizontal overflow, dock rendered.
- Zero `pageerror` events in desktop and phone contexts.

## Verification

CI red run `49009481748` on the test-only SHA `718ea89d` failed exactly as
expected in the `web` job (`the dotted title survives the rename`, actual
`Archive/Dotted v2.md`, expected `Archive/Dotted v2.0.md`). The final
six-job gate is dispatched on the exact final SHA of this branch; the run id
and job results are in the handoff report.
