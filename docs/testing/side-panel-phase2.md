# Side panel phase 2 — verification (branch claude/side-panel-2)

Design: [`docs/design/side-panel.md`](../design/side-panel.md), phase 2 (widths and peek). Synthetic vault only (`?store=opfs`: `Hub` with one property and a link to `Leaf`, `Leaf`, `Lonely`). No generated WASM committed.

## What the probe adds (`scripts/web_side_panel_probe.mjs`)

1. Normal width: grip range 240–520 at 1440 px; double-click resets to 300.
2. Peek width: a peek opens at 480 (range 360–720); a resized peek width (520) is remembered for the next peek while closing the peek returns to the normal 300; the peek title and its buttons share one row.
3. Under a peek opened beside the open note ("Open beside" on a link), the main note's sections stay below in a fold ("Details of Hub"), closed at first, and its properties stay there instead of jumping into the document.
4. Source view: Properties show read-only ("Read-only in the Source view.", no "Add property").

`scripts/web_graph_panel_probe.mjs` (from #148) asserted the old rule "a Graph-opened note widens the panel to its maximum; a hand-set width is kept". The agreed design replaces it: the Graph peek takes the peek width, the normal width returns when the peek closes, and a hand-set peek width is kept. The probe now asserts exactly that.

## RED (phase 1 build, `claude/side-panel` at `ece6835`)

```
FAIL chromium/desktop normal width: normal width range at 1440 px
FAIL chromium/desktop peek width: peek width range at 1440 px
FAIL chromium/desktop main note under a peek: the main note's sections stay below the peek
FAIL chromium/desktop properties in Source: locator.waitFor: Timeout 20000ms exceeded.
FAIL chromium/desktop graph note panel: the normal width returns with Context: 420.0 vs 300.0 (tolerance 1)
```

## GREEN (this branch)

`web_side_panel_probe.mjs` 10/10, `web_graph_panel_probe.mjs` 7/7, `web_shell.mjs`, `web_editor_polish_probe.mjs`; UI unit tests 789 pass (two new width tests in `panel-layout.test.ts`); `tsc` web and desktop.

During the work the first screenshot showed the peek header broken (title, Open in tab and Close stacked): a generic `.ctx section > div` grid rule. Fixed, and the probe checks the row.

## Screenshots

`side-panel-phase2/before-*.png` (phase 1 build) and `after-*.png`: peek (`desktop-peek`), Source view (`desktop-source`), note (`desktop-note`), phone note (`phone-note`), light and `-dark`.
