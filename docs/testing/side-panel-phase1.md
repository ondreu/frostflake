# Side panel phase 1 — verification (branch claude/side-panel)

Design: [`docs/design/side-panel.md`](../design/side-panel.md), phase 1. Synthetic vault only (`?store=opfs`, three Markdown notes: `Hub` with one property and a link to `Leaf`, `Leaf` linking back, `Lonely` with no links). No real vault, disk or user file was touched; no generated WASM was committed.

## Probe

`scripts/web_side_panel_probe.mjs` (1440x900 and 412x915) checks:

1. The panel header and accessible name say "Note" for a note.
2. Sections in order: Properties, Backlinks, Links from this note, Similar (when the host has it), Info; each with the shared header (title, count, `aria-expanded`). The properties card sits in the Properties section. The old note card is gone.
3. Info starts collapsed; expanded it names the kind and counts words, with no revision hash and no file path.
4. Empty states: "No notes link here yet.", "This note links to no other notes." (the section stays), "No properties.".
5. A collapsed Backlinks stays collapsed after a reload, keeps its count, and leaves the other sections alone.
6. The Graph view names itself "Graph"; "No note selected" is not shown.
7. At the panel's minimum width the sections do not hold the panel wider (a long nowrap title did, 205 vs 200 px, until fixed).
8. Phone: no side panel (unchanged in this phase).

`web_checks.sh` runs it next to `web_graph_panel_probe.mjs` (Chromium in CI, and Firefox where the job passes `--browser firefox`).

## RED (on `main` at `a6937a8`, Chromium)

```
FAIL chromium/desktop note sections: page.waitForFunction: Timeout 20000ms exceeded.   (no section frame)
FAIL chromium/desktop empty states: page.waitForFunction: Timeout 20000ms exceeded.
FAIL chromium/desktop collapse is remembered: waiting for locator('[data-panel-section="backlinks"] > header button[aria-expanded]')
FAIL chromium/desktop other views: 'Context' !== 'Graph'
PASS chromium/phone phone unchanged
```

## GREEN (this branch, Chromium)

```
PASS chromium/desktop note sections: properties, backlinks, outgoing, similar, info
PASS chromium/desktop empty states: backlinks, links, properties
PASS chromium/desktop collapse is remembered: after reload
PASS chromium/desktop other views: graph
PASS chromium/desktop narrowest width: 200.0px
PASS chromium/phone phone unchanged: no side panel; properties stay in the note
```

Also run on this branch: `web_graph_panel_probe.mjs`, `web_shell.mjs`, `web_tags_search.mjs`, `web_editor_polish_probe.mjs` (all pass); `node --experimental-strip-types --test packages/ui/tests/*.test.ts` (787 pass, including `panel-layout.test.ts`); `tsc` for `apps/web` and `apps/desktop`. Firefox is not installed in the session container; CI covers it.

## Screenshots

`side-panel-phase1/before-*.png` and `after-*.png`: desktop note (`desktop-note`), empty note (`desktop-empty`), Graph (`desktop-graph`) and phone note (`phone-note`), each light and `-dark`. The phone shots are unchanged by design: the phone sheet is phase 5.
