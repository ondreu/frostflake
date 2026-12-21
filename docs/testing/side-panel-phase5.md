# Side panel phase 5 — verification (branch claude/side-panel-5)

Design: [`docs/design/side-panel.md`](../design/side-panel.md), phase 5: the phone's Links & info sheet and the backlinks chip. Synthetic vault only (Hub, Leaf, Lonely, Outlined). No generated WASM committed.

## Probe (`scripts/web_side_panel_probe.mjs`, check "phone Links & info sheet")

On a 412×915 phone viewport: the note's ⋯ menu has Links & info, which opens a dialog sheet with Outline, Backlinks, Links from this note, Similar and Info; the sheet starts at half height (≤ 60% of the screen) and the handle makes it full (≥ 85%); Escape closes it; the chip under Hub reads "1 backlink" and opens the same sheet; tapping the backlink Leaf closes the sheet and opens Leaf; Lonely shows no chip.

## RED (phase 4 build, `claude/side-panel-4` at `ac06388`)

```
FAIL chromium/phone Links & info sheet: locator.click: Timeout 30000ms exceeded.
```

## GREEN (this branch)

`web_side_panel_probe.mjs` 12/12; UI unit tests 795 pass; `tsc` web and desktop.

## Screenshots

`side-panel-phase5/before-phone-{note,menu}*.png` (phase 4: no chip, no menu item) and `after-phone-{note,menu,sheet}*.png`, light and dark. Desktop is unchanged by this phase.
