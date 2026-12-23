# Web bug hunt — 2026-12-12 (iris/web-explore, from origin/main 8d850e86)

## Status summary — re-run 2026-12-14 on current main (85d3a28b)

Re-run in Chromium on a fresh build of `origin/main`
`85d3a28bb6a913c8fed7cb4f39a902292066c0a0`, through
`scripts/run_heavy.sh --exclusive --wait` on the build desktop, over both
OPFS and IndexedDB. `web_checks.sh` exited 0 at that SHA.

| ID | Status | Evidence on current main |
| --- | --- | --- |
| WEX-01 | [fixed in `5024f863`, `ea05c6e5`; merged in `a52d0fbe`] | Refused save merges or keeps a durable draft; `web_drafts.mjs` cases 2–3 green |
| WEX-02 | [fixed in `768b3774`, `5ee38102`] | Debounced autosave + persisted draft; `web_drafts.mjs` cases 1 and 4 green, both stores |
| WEX-03 | [fixed in `cc782870`, `4dfb68bb`] | Explorer rename/move dialogs and vault trash with restore; `web_spike.mjs` renameDelete green |
| WEX-04 | [fixed in `0d8cc53d`, `bc626d74`] | Select-all + Replacement writes only the replacement: probe stored `"REPLACEMENT ONLY\n"` in OPFS and IndexedDB |

Exploratory Playwright hunt on the build desktop
(`scripts/run_heavy.sh --exclusive --wait`, Chromium, OPFS store) against a
fresh local build of current `main`. Synthetic data only. Known/assigned
items skipped: empty-note first keystroke, dropped-PDF vanishing, desktop
latency cleanup. Prior report: `docs/bugs/2026-12-11-web.md` (WEB-01..11);
WEB-02 and the empty-note fix have since merged and are verified below.

Method: notes seeded through the app's own store API
(`window.pkmSpike.store.put`, as in `web_spike.mjs`) plus a page reload;
every edit driven through the real UI (live preview editor, switcher,
explorer, Source view) and verified byte-for-byte in the store.

## Confirmed working (no bug)

- Fast typing (70 chars, no delay) into a paragraph: saved byte-exact.
- Large paste (500 lines via synthetic ClipboardEvent): all 500 lines saved.
- CRLF note: all CRLF preserved after an edit (4 CRLF kept).
- BOM note: BOM bytes kept after an edit.
- Undo/redo in live preview: Ctrl+Z removed the appended word, Ctrl+Shift+Z restored it.
- Task toggle: clicking the checkbox flipped `- [ ]` to `- [x]` in stored bytes.
- Search (Ctrl+K switcher): body search finds both notes by body-only words
  ("quokka", "zebra") with excerpts. (WEB-05 from 2026-12-11 appears fixed.)
- Wikilink: rendered as a button; click opens the target note.
- Broken wikilink: click shows "No file named … yet." and the source note stays open; LINKS panel shows it missing. No crash, no data loss.
- Daily note: sidebar Daily opens `Daily/2026-12-12.md` for today.
- Table cell edit: double-click a cell, type, Enter — `| two |` became `| twoX |`, other bytes untouched. (Single click + type does not edit; the grid needs double-click, consistent with Bases cells.)
- Invalid frontmatter note: body still editable and saved; the bad YAML block is preserved byte-for-byte.
- Quota failure (simulated `QuotaExceededError` on save): status reads "The browser could not save the note. The draft is kept. QuotaExceededError: …", the draft stays visible, stored bytes unchanged. No silent loss.
- Source view replace: select-all + Replacement + Save change saves the replacement (see WEX-04 for a selection nuance found while probing).

## WEX-01 — Two tabs on one vault: second tab's edit refused, text only in a dismissible banner [data loss risk, medium] — FIXED — [fixed in `5024f863`, `ea05c6e5`; merged in `a52d0fbe`]

Fix (branch `iris/editor-never-lose-text`): a refused save now tries the
core three-way merge (`pkm_core::merge::merge3`, the sync auto-merge rules;
base = the text the edits were typed against, ours = the held draft,
theirs = the current file) through the host's `mergeNotes` (WASM
`pkm_merge_notes` on web, the `merge_notes` Tauri command on desktop).
A clean merge is saved as one revision-checked whole-note edit and
announced ("Merged with changes made elsewhere."). An overlap keeps the
whole held draft in the persistent draft store (web: a side IndexedDB
database beside the vault store; desktop: `drafts/<vault-id>/` under the
app data folder) behind a banner showing both versions with Keep mine /
Keep theirs / Copy; the banner reappears after a reload until one is
chosen. Tests: `scripts/web_drafts.mjs` cases 2–3 (both tabs, merge and
banner-survives-reload with byte-exact Keep mine/Keep theirs),
`packages/ui/tests/draft-store.test.ts` (merge decision).

Repro:
1. Open the same vault/note in two tabs (same browser context, `?store=opfs`).
2. Tab 1: append ` TABONE`, Escape — saved.
3. Tab 2 (still showing the old text): append ` TABTWO`, Escape.

Expected: both edits survive (merge), or tab 2's text is preserved durably
(sync conflict copy / recovery version) with a clear path to restore it.

Actual: tab 2's save is refused. Status: "This part of the note changed
elsewhere, so your edit was not saved. The latest version is shown; your
text is below." The lost text (`Version one. TABTWO`) appears only in an
in-memory banner (`rich-editor.tsx` `lost` state, with Copy/Dismiss
buttons). Reloading the tab or dismissing the banner without copying loses
it for good; nothing is written to the vault (no conflict sidecar, no
recovery copy for this path).

Severity: medium. No silent corruption — the refusal is loud — but the
preservation is ephemeral. A user who reloads (the natural reaction to a
stale tab) loses the text permanently. Fix direction: persist lost text as
a recovery/conflict sidecar (the sync conflict path already writes visible
copies), or keep the banner until explicitly copied/dismissed across
reloads (localStorage draft). Not fixed here: the fix touches the
save/conflict design (WEB-02 area) and exceeds a small patch.

## WEX-02 — Unsaved draft lost on page reload [data loss risk, medium] — FIXED — [fixed in `768b3774`, `5ee38102`]

Fix (branch `iris/editor-never-lose-text`): the note editor autosaves
through the normal revision-checked byte-patch path after ~1 s without
typing (debounced) and on blur/Escape/tab switch/`visibilitychange`
hidden — not only on Escape. Every editor change also writes
`{path, base revision, base text, draft text, time}` to the persistent
draft store (web: side IndexedDB; desktop: app data folder, never the
vault). On opening a note with a draft whose base revision still
matches, it is restored into the editor and saved; a moved base goes
through the WEX-01 merge/banner path. Drafts are deleted once saved.
`beforeunload` asks only while a draft is unsaved. Tests:
`scripts/web_drafts.mjs` cases 1 and 4 (type, reload without Escape;
BOM/CRLF byte preservation), the desktop restart step in
`scripts/desktop_window.mjs`.

Repro: open a note, type ` UNSAVED_MARKER_XYZ` in the live preview, reload
the page without pressing Escape (or closing the tab).

Expected: the draft is kept (autosaved or restored) or the app warns before
unload; at minimum the typed text survives a reload.

Actual: after reload the note is the last saved version; the typed text is
gone. There is no `beforeunload` warning and no persisted draft for the
live-preview editor.

Severity: medium. The editor saves on Escape/blur; a crash, reload, or tab
close between keystrokes and Escape loses everything typed since the last
save. (Related prior finding in `2026-12-11-web.md` offline flow.)
Fix direction: debounced autosave already exists for drawings (800 ms);
apply persisted-draft restore (or at least a `beforeunload` guard) to the
note editor. Not fixed here: behavior/design choice with WEB-02.

## WEX-03 — No rename/move/delete/trash in the web UI [broken function, medium] — [fixed in `cc782870`, `4dfb68bb`]

Repro: open the web app, right-click a note in Files, look for Rename /
Move / Delete; also check the note header/context menus.

Expected: a user can rename, move, delete (to trash) and restore a note
from the UI — the host API fully supports it (`moveNote`, `renameNote`,
`planDelete`, `deleteNote` in `browser-host.ts`, exercised by
`web_spike.mjs` renameDelete).

Actual: explorer rows are plain open buttons; no context menu, no rename or
delete control anywhere in `explorer.tsx` / `editor.tsx`. (Same as WEB-03
in the 2026-12-11 report; the host side is now complete, the UI is not.)

Severity: medium (broken function, known). The UI shell redesign in
parallel may add it; recorded here so the behaviour gap stays visible.
No code change in this task (UI shell owned by the parallel redesign).

## WEX-04 — Source view: "select all" then typing in Replacement can append instead of replace if the Markdown selection is lost [minor, needs confirmation] — [fixed in `0d8cc53d`, `bc626d74`; probe confirmed both stores]

Found while probing: after Ctrl+A in the Markdown textarea, filling the
Replacement box and clicking Save change saved the replacement at the
cursor (byte 0) and kept the original document after it, i.e. the
selection did not cover the whole document in that run. This may be a
probe artifact (focus/selection timing after `Control+Home` + `Control+A`
in a read-only textarea). If real: a user who selects-all, types a
replacement, and saves silently gets replacement+original concatenated.
Severity: minor pending a precise reproduction (see probe
`sourceprecise` in the hunt notes). No fix attempted.

## Areas covered

Live-preview typing (fast, paste-large), undo/redo, task toggle, table
double-click cell edit, wikilink open + broken wikilink, CRLF, BOM,
invalid frontmatter, daily note open, switcher body search, quota-failure
draft keeping, Source-view replace, two-tab same-vault edit, offline
reload with unsaved draft, rename/delete UI scan (none), seeded starter
vault via `web_welcome.mjs` expectations (read, see below).

Seeded starter vault note: plan.md (UI chunk A gate) flagged
`web_welcome.mjs:124` red on the gate branch because the first vault held
the full seeded set where the test expected only `Inbox/Synthetic.md`.
On current main the assertion is `includes("Inbox/Synthetic.md")` and the
second vault is asserted seeded (`Start here.md`, >20 files), so the
known gate failure appears already resolved on main; not re-run here due
to the build desktop's Data-disk floor (see verification note in the task report).

## Not covered / blocked

- Bases table view live probe (`.base` open path differs from notes; probe
  written, run blocked by the Data-disk floor at hunt time).
- IndexedDB store variant for the two-tab and reload probes (OPFS used;
  `web_spike.mjs` covers IDB for its scenarios in CI).
- Attachments paste/drop (covered by `web_attachments.mjs` in
  `web_checks.sh`; re-running it was in the blocked gate).
