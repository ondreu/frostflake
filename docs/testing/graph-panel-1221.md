# Graph panel fixes — verification (branch dev/graph-panel-1221)

Synthetic vault only (`?store=opfs`, four Markdown notes with `[[links]]` and one
`%%comment%%`). No real vault, disk or user file was touched. All browser runs
used a locally built `apps/web/dist`; no generated WASM was committed.

## Probe

`scripts/web_graph_panel_probe.mjs` seeds the vault, opens the Graph at 1440x900
and 412x915, and checks:

1. Toolbar controls stay inside the bar, the filter icon is centred in its
   button, and the count and FPS share one row on a phone.
2. A Graph node opens the second editor in Context; the panel reaches its
   `aria-valuemax`; switching the main tab to another note restores Context;
   a width set with the resize grip is kept on later Graph opens. Phones open
   the note in the main view and have no second-editor panel.
3. The note text column keeps its left edge when comments are shown. The rail
   uses the free right margin and takes a measured, bounded amount from the
   column only when that margin is too small for a readable card; the phone
   keeps the marker + sheet. A 1920px window checks the full-width rail.

`web_checks.sh` runs the probe with Chromium in `web-rest2`; `check.yml` runs it
with Firefox in `web-firefox`.

## RED (before the fixes, head 074de7da)

| Case | Chromium | Firefox |
| --- | --- | --- |
| Toolbar icon alignment, desktop | `filter icon must be centred in its button: 84.8 vs 74.0 (tolerance 2)` | `84.9 vs 74.0` |
| Toolbar icon alignment, phone | `98.8 vs 88.0` | `98.9 vs 88.0` |
| Graph note panel width | `graph-opened note must widen the side panel to its maximum (300.0 < 380)` | same |
| Comment text column | `comments must not narrow the text column: 464.0 vs 728.0 (tolerance 4)` | same |

Phone marker/sheet and graph-node-to-main-view passed before and stayed green.

## GREEN (after the fixes)

Both browsers, light and dark, desktop and phone:

```
PASS <browser>/desktop toolbar: geometry, wrap and alignment
PASS <browser>/desktop graph note panel: widened to 420px, Context restored, manual 200.0px kept
PASS <browser>/desktop comment column: text column 760.0px -> 688.0px; rail 140.0px
PASS <browser>/wide desktop rail: rail 240.0px, text 760.0px -> 760.0px
PASS <browser>/phone toolbar: geometry, wrap and alignment
PASS <browser>/phone graph note panel: note opened in the main view, no second editor
PASS <browser>/phone comment column: marker opens a sheet, no rail
PASS <browser>: 7 graph-panel assertions
```

Regression checks on the same bundle: 906 unit tests passed
(`node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts`),
`web_editor_polish_probe.mjs` passed for desktop-light, desktop-dark and
phone-light, `web_mobile.mjs` passed, and the previously failing
`WEB_SPIKE_ONLY=comment-workspace scripts/web_spike.mjs` scenario passed.
An earlier attempt that switched narrow desktop margins to a sheet broke that
scenario in CI; the final build keeps the desktop rail and reduces the text
column by 72px at 1440 instead. `tsc` reported the same 22 local errors as the
pre-fix bundle, all in `sync.ts` from the local WASM stub, none in changed files.

## Screenshots

| Before (Chromium) | After |
| --- | --- |
| `graph-panel-1221/before-chromium-desktop-graph.png` | `graph-panel-1221/after-chromium-desktop-graph.png`, `after-firefox-desktop-graph.png` |
| `graph-panel-1221/before-chromium-desktop-beside.png` | `graph-panel-1221/after-chromium-desktop-beside.png`, `after-firefox-desktop-beside.png` |
| `graph-panel-1221/before-chromium-desktop-comments.png` | `graph-panel-1221/after-chromium-desktop-comments.png`, `after-firefox-desktop-comments.png` |
| `graph-panel-1221/before-chromium-phone-graph.png` | `graph-panel-1221/after-chromium-phone-graph.png`, `after-firefox-phone-graph.png` |

Extra after images: `graph-panel-1221/after-chromium-wide-comments-rail.png`
(width 1920, rail beside unchanged text) and
`graph-panel-1221/after-chromium-phone-graph-dark.png`. All files are under
`docs/testing/`. The "before" set is Chromium; the Firefox RED numbers above
are the same geometry, and Firefox "after" images are listed here.

## Not run

Native desktop window probes, Android, real vault writes and recovery were not
part of this UI-only brief. The local browser used an installed Chromium and a
locally installed Firefox; CI uses its pinned browsers.
