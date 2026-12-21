# Side panel phase 4 — verification (branch claude/side-panel-4)

Design: [`docs/design/side-panel.md`](../design/side-panel.md), phase 4: the Outline section. Synthetic vault only (adds `Outlined.md`: frontmatter, `# Outlined`, `## Second`, a fenced block containing `# not a heading`, `### Third **bold**`, and enough paragraphs to scroll). No generated WASM committed.

## Unit tests (`packages/ui/tests/outline.test.ts`)

Levels, text and both offsets (UTF-8 bytes for the Preview's anchors, UTF-16 for the Source view, checked with a non-ASCII heading); frontmatter, backtick and tilde fences, hashtags, indented code, empty and seven-hash lines skipped; BOM and CRLF; markup and link labels; the current heading for a position.

## Probe (`scripts/web_side_panel_probe.mjs`, check "outline")

Section order now Properties, Outline, Backlinks, …; Outlined.md lists exactly `Outlined`, `Second`, `Third bold` (count 3); clicking Third brings that heading to the top of the note and marks it; scrolling back to the top moves the mark to `Outlined`; in the Source view clicking Second focuses the text with the caret on the `## Second` line and marks it.

## RED (phase 3 build, `claude/side-panel-3` at `1336f0a`)

```
FAIL chromium/desktop note sections: section outline missing (properties,backlinks,outgoing,similar,info)
FAIL chromium/desktop outline: locator.waitFor: Timeout 20000ms exceeded.
```

## GREEN (this branch)

`web_side_panel_probe.mjs` 12/12, `web_graph_panel_probe.mjs` 7/7, `web_editor_polish_probe.mjs`; UI unit tests pass; `tsc` web and desktop.

## Screenshots

`side-panel-phase4/before-desktop-outline*.png` (phase 3) and `after-desktop-outline*.png`, light and dark, plus `after-desktop-outline-source.png` (Source view, caret on `## Second`). The phone gets the Outline in phase 5's sheet.
