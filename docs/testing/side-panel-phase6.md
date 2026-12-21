# Side panel phase 6 — verification (branch claude/side-panel-6)

Design: [`docs/design/side-panel.md`](../design/side-panel.md), phase 6: hide, show and reorder sections; `resolveSections`; hidden sections are not fetched. Synthetic vault only. No generated WASM committed.

## What the user gets

- Panel header: a ⋯ button, *Customise panel…*, opens a small list in the panel: one row per section with a checkbox (shown) and Up/Down buttons. Escape or Done closes it and returns the focus to the button; after a move the focus stays on the moved row.
- Settings → Appearance → Side panel: the same list.
- The choice is per device (`pkm-layout` → `sections`, full order saved); the phone's Links & info sheet uses it too.
- A hidden Similar does not query the index; hiding both Backlinks and Links from this note skips the link query.

Deviation from the design text: the header has a single *Customise panel…* button rather than a menu with one item; a menu holding one entry would be an extra click for nothing. A menu can come when the header has a second action.

## Unit tests (`packages/ui/tests/panel-layout.test.ts`)

`resolveSections` (defaults, saved order, unavailable Similar, unknown ids dropped, a missing id placed after its default predecessor), `moveSection` (ends do not move), `withHidden`, `linkRequests` (what hidden sections still fetch).

Bug found by the probe and fixed with a test that fails without it: collapsing a section saved only that section, which then counted as placed first; after expanding Info and toggling Backlinks, Info showed above Backlinks. `withCollapsed` now saves the full order ("collapsing a section never moves it").

## Probe (`scripts/web_side_panel_probe.mjs`, check "customise sections")

Default order; hide Similar and move Backlinks up twice in the header list → `backlinks,properties,outline,outgoing,info`; the focus stays on the row; Up is disabled at the top; Escape closes and focuses the header button; after a reload the order and the hidden section stay; Settings → Appearance lists the same order with Similar unchecked; restoring there brings back the default order in the panel.

## RED (phase 5 build, `claude/side-panel-5` at `05f56f3`)

```
FAIL chromium/desktop customise sections: locator.click: Timeout 30000ms exceeded.
```

Unit test before the `withCollapsed` fix: `not ok 14 - collapsing a section never moves it (full order saved)`.

## GREEN (this branch)

`web_side_panel_probe.mjs` 13/13, `web_graph_panel_probe.mjs` 7/7, `web_shell.mjs`; UI unit tests 800 pass; `tsc` web and desktop.

## Screenshots

`side-panel-phase6/before-*` (phase 5) and `after-*`, light and dark: the note's panel (the new ⋯ button in the header), the open customise list after the moves, Settings → Appearance → Side panel, and the phone sheet (unchanged with the default order).
