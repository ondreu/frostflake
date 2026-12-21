# Side panel phase 7 — verification (branch claude/side-panel-7)

Design: [`docs/design/side-panel.md`](../design/side-panel.md), phase 7: an open attachment's panel. Synthetic vault only (adds `Chart.png`, a 1×1 PNG, and `Loose.txt`). No generated WASM committed.

## What changed

- Header "Attachment" (already there since phase 1); the body was "Nothing to inspect in this view." and is now **Info**: Kind ("PNG image", "PDF", "Audio (MP3)", "Text (rust)", "ZIP file", …) and Folder. Info is always open here (it is the only section), so it has a plain heading instead of a fold.
- No *Customise panel…* for an attachment (nothing to order).

## Not done, and why (question for the user)

The design lists **size, modified** and **Backlinks** for an attachment. None can be built without a core or host change:

- No host call returns a file's size or modified time (web store, desktop and Android would each need one).
- The note graph (`pkm-retrieval` `graph::build`) holds notes only, and the delete planner (`plan_broken_links`) resolves only `md`, `csv`, `canvas`, `base`, `excalidraw`, `html` targets; an embedded PNG, PDF or audio file is found by neither. A Backlinks section built on them would say "No notes link to this file yet." for an embedded image, which is false.

A read-only core query "notes linking to this path, any extension" (and a `fileInfo` host call) touches `pkm-retrieval`, the web and desktop hosts and the WASM export, so it waits for the user's go-ahead.

## Unit tests (`packages/ui/tests/attachment-info.test.ts`)

Kind wording for image, PDF, audio, video, text with and without a language, other with and without an extension.

## Probe (`scripts/web_side_panel_probe.mjs`, check "attachment")

Opening `Chart.png`: header Attachment; sections exactly `info`, not folded; Kind "PNG image", Folder "Vault"; no "Nothing to inspect"; no customise button. `Loose.txt`: Kind "Text …".

## RED (phase 6 build, `claude/side-panel-6` at `a216c98`)

```
FAIL chromium/desktop attachment: chromium/desktop: Info, open (no folding)
```

## GREEN (this branch)

`web_side_panel_probe.mjs` 14/14, `web_graph_panel_probe.mjs` 7/7; UI unit tests 801 pass; `tsc` web and desktop.

## Screenshots

`side-panel-phase7/before-desktop-attachment*.png` and `after-desktop-attachment*.png`, light and dark. The phone has no side panel for an attachment (unchanged).
