# Side panel phase 3 — verification (branch claude/side-panel-3)

Design: [`docs/design/side-panel.md`](../design/side-panel.md), phase 3: the AI dock is decoupled from the inspector. Synthetic vault only; no generated WASM committed.

## Probe (`scripts/web_side_panel_probe.mjs`, new check "AI dock apart from the inspector")

Both closed → rail; the rail's AI opens the dock **without** the inspector, and the dock takes at least 80 % of the column; that state survives a reload; Show context (in the dock's head) adds the inspector and keeps the chat; Close context leaves the dock; closing the dock shows the rail; the rail's Show context opens the inspector without the chat.

`scripts/web_shell.mjs` assumed that closing the inspector also hid an open AI dock; it now expects the dock to stay alone, closes it, and checks that the rail's AI leaves the inspector closed.

## RED (phase 2 build, `claude/side-panel-2` at `eee0449`)

```
FAIL chromium/desktop AI dock apart from the inspector: opening AI from the rail must not open the inspector
web_shell.mjs: fails waiting for .ai-alone-head
```

## GREEN (this branch)

`web_side_panel_probe.mjs` 11/11, `web_shell.mjs`, `web_graph_panel_probe.mjs` 7/7; UI unit tests pass (new `rightColumn` test); `tsc` web and desktop.

## Screenshots

`side-panel-phase3/before-desktop-rail-ai*.png` (phase 2: the rail's AI opened the inspector too) and `after-desktop-rail-ai*.png` (AI alone), light and dark; the phone is unchanged.
