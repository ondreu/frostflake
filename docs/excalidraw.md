# Excalidraw drawings

Frostflake creates, opens, edits, and embeds Excalidraw drawings in the files
the Obsidian Excalidraw plugin uses, so one vault works in both apps
(user decision, December 10; `docs/ui-spec.md`, delivery item 9). The format
lives in the shared core, `crates/pkm-excalidraw`; desktop and MCP call it
natively and the web calls it through the WASM ABI. The TypeScript side only
hosts the Excalidraw editor and passes scene JSON to and from the core.

## Files

The format follows the plugin's source (`zsviczian/obsidian-excalidraw-plugin`,
2.30.0: `src/constants/constants.ts` `FRONTMATTER`,
`src/shared/ExcalidrawData.ts` `generateMDBase`,
`src/shared/excalidrawMarkdownParsing.ts`, `src/utils/sceneDataUtils.ts`).

### `Name.excalidraw.md`

```
---

excalidraw-plugin: parsed
tags: [excalidraw]

---
==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== You can decompress Drawing data with the command palette: 'Decompress current Excalidraw file'. For more info check in plugin settings under 'Saving'


# Excalidraw Data

## Text Elements
Pump ^t1a2b3c4

## Element Links            (optional: id: link)
## Embedded Files           (optional: fileId: [[image.png]])
f1a2b3c4d5e6f7a8b9c0: [[Pump.png]]

%%
## Drawing
```compressed-json
N4KAkARALgngDgUwgLgAQQQDwMYEMA2AlgCYBOuA7hADTgQBuCpAzoQPYB2KqATLZMzYBXUtiRoIACyhQ4zZAHoFAc0JRJQgEYA6bGwC2CgF7N6hbEcK4OCtptbErHALRY8RMpWdx8Q1TdIEfARcZgRmBShcZQUebQBmAAZtRJo6IIR9BA4oZm4AbXAwUDBSiBJuCFIARlweTXjsABY00shYRErA7CiOZWDWssxuasTE/jKYEbGJyAoSdW4eGaLI

SQRCZWlp8dWIa37xVF22iGYoUjYAawQAYTZ8NlJKgGJqhHf3wchNXGwr5SXIQcYj3R7PCQXazMOC4QI5b4QABmhHw+AAyrABhJBB5EedLjcAOoLSQjWZnC7XBCYmDY9C4ioUoFbDjhPJoaoUtiw7BqKaclanQHCOAASWIHNQ+QAuhSkeQshLuBwhGiKYQQVhKrhUszhCC2cwpSVTh0jvFVgBfClhBDEEbLE5lRgsdhcTkU12sTgAOU4YmmAHYNcw
```
%%
```

- Everything above the data section (`# Excalidraw Data`, or `%%` and then
  `# Excalidraw Data` when the text elements are commented out) is the
  note's own part: the frontmatter, the user's keys, and any Markdown.
- `## Text Elements` lists each text element that is not deleted, as
  `text ^id` and then a blank line. The text is `rawText`, else
  `originalText`, else `text`.
- `## Drawing` holds the scene. With compression on (the plugin's default),
  the block is `compressed-json`: LZ-String `compressToBase64` of the scene
  JSON, cut into chunks of 256 characters that are separated by blank lines.
  Without compression, it is a `json` block. The scene JSON is indented with
  tabs.
- A blank drawing the plugin creates has only the frontmatter, a blank line,
  and the `## Drawing` block. Its first save adds the data section.

### `Name.excalidraw`

These are plain Excalidraw JSON files (the scene object). They are read and
saved in their own indentation. New files use two spaces.

## Compatibility rules

- **Round trip.** A file the plugin wrote opens and closes without a write.
  A save that changes nothing (same elements, files, and persisted
  `appState`: `viewBackgroundColor`, `gridSize`, `theme`) plans no patch.
  Scroll, zoom, and selection never cause a save on their own.
- **One patch per save.** A save is one byte patch through the shared write
  path, the same revision-checked edit as any note, and covers the smallest
  span that changed. Only the `## Text Elements` entries and the
  `## Drawing` block change. The note's own part, `## Element Links`,
  `## Embedded Files`, and anything after the closing `%%` stay byte for byte.
  A text entry whose text did not change keeps its old bytes.
- **Form kept.** A compressed block stays compressed and a `json` block stays
  `json`. Line endings follow the file.
- **New files** are written in the shape the plugin saves: its frontmatter,
  the data section, and a `compressed-json` block. A drawing made in a note
  is named after it (`Pump – drawing.excalidraw.md`; a taken name gets a
  number); any other gets the plugin's default name,
  `Drawing YYYY-MM-DD HH.mm.ss.excalidraw.md` (the plugin's
  `drawingFilenamePrefix` and `drawingFilenameDateTime`), placed in the
  folder from Settings → Editor → Excalidraw folder, whose default is the
  plugin's `Excalidraw`.
- **Elements written by the core** carry the fields the plugin and
  Excalidraw 0.18 need: `id`, `type`, geometry, colors, `fillStyle`,
  `strokeWidth`, `strokeStyle`, `roughness`, `opacity`, `groupIds`,
  `frameId`, `roundness`, `seed`, `version`, `versionNonce`, `isDeleted`,
  `boundElements`, `updated`, `link`, and `locked`. Text elements also get
  `fontSize`, `fontFamily` (5), `textAlign`, `verticalAlign`,
  `containerId`, `originalText`, `autoResize`, and `lineHeight`. Arrows and
  lines get `points`, `startBinding`, `endBinding`, and arrowheads. The
  fractional `index` is left out; Excalidraw and the plugin fill it in on
  load.
- **Unknown fields** that Obsidian or Excalidraw add to an element (for
  example `customData`, `index`, or `rawText`) keep their values on every
  edit.
- **Deleted elements** stay in the scene with `isDeleted: true`, as
  Excalidraw and the plugin keep them.

## App

- A drawing opens as a document in the editor (the Drawing view; Source
  still shows the file). The editor is the official
  `@excalidraw/excalidraw` 0.18 (MIT) and loads only when a drawing opens,
  so the main bundle does not carry it.
- Autosave runs 800 ms after the last change a person made. A save that
  finds the file changed elsewhere stops autosaving and offers
  **Reload latest version** or **Keep my drawing**, which saves this
  drawing over the latest file. A change made elsewhere while nothing is
  unsaved shows up at once.
- A drawing is saved at once when its tab closes, when the app goes into the
  background and when the pointer leaves the page. A page that closes before a
  save is done keeps the drawing in this device's own storage
  (`pkm.drawing.<vault>.<path>`); it is saved to the file and removed there when
  the drawing next opens on this device, or, when the file has changed since,
  the same two ways on are offered. The browser asks before it closes only when
  that storage is not available.
- A new name or place waits until the drawing is saved, and is refused while it
  cannot be. This holds for the title, the dialog, the Explorer, the Inbox, a
  folder's own move or rename, and Undo. What is drawn while the file moves goes
  to the file in its new place. Undo of a folder's move is refused when a drawing
  in it has changed since; the change stays.
- The copy on this device goes with the file: a move takes it along and leaves
  nothing under the old path, and deleting the drawing, its folder or the vault
  in the browser deletes it, because it is plain text. A delete does not wait for
  a drawing that cannot be saved. A file moved or deleted outside the app keeps
  its copy under the old path.
- The light or dark theme follows the app; the file's own `appState.theme`
  is never changed by the app theme. The drawing is read-only when the vault
  is.
- Excalidraw's fonts are served from the app's own origin
  (`EXCALIDRAW_ASSET_PATH`; `packages/ui/build/excalidraw-fonts.ts` copies
  them into the build), so the Content Security Policy keeps `font-src 'self'`.
- Embeds `![[Name.excalidraw]]` and `![[Name.excalidraw.md]]` in notes show a
  plain SVG from the core's scene at once, then Excalidraw's own hand-drawn
  picture (`drawing-picture.ts`, loaded lazily). It follows each save. An empty
  drawing shows "Empty drawing – click to draw". A click opens the drawing.
  Obsidian resolves `Name.excalidraw` to `Name.excalidraw.md`, and so does
  the core's link resolver.
- **New drawing** is in the Files header (it creates the drawing in the
  configured folder) and under each open folder (it creates the drawing
  there).
- `/drawing` in a note opens the new drawing at once, with the pen in hand. On
  the desktop it has its own tab; one line above it holds the way back to the
  note, the name (click to rename) and whether it is saved. A save that fails
  says so there and can be tried again.
- The menu holds **Save as PNG**, **Save as SVG** (light, with the fonts
  inside), the library, and the tools seldom needed.
- A picture, in a note or saved, takes only plain CSS colours from the file
  (the `color()` filter of `excalidraw.ts`); anything else gets the default one.
- On the phone the drawing fills the screen, with touch drawing on the
  canvas and the tools at the bottom.
- Search (desktop, web, and MCP) indexes a `.excalidraw.md` drawing by its
  text: the lines above the data and the Text Elements, under the file name
  as its title. The `## Drawing` scene block, the plugin's "Switch to
  EXCALIDRAW VIEW" banner, and the `%%` markers are not indexed: embedding
  the base64 scene lines (each near the model's 512-token limit) made the
  desktop's first hybrid search wait for them. Plain `.excalidraw` files are
  not indexed.

## MCP tools

Agents draw through `crates/pkm-mcp`, with the same core as the app.

- **`read_drawing`** `{ path }` (read-only, always offered) returns
  `{ path, revision, kind, compressed, background, elements, element_count }`.
  `elements` is a compact list, not the raw scene. Each entry has `id`,
  `type`, `x`, `y`, `width`, and `height`; `stroke_color` and
  `background_color`; `text` (a shape's label, or a text element's text);
  `container` (the shape a label belongs to); `start`, `end`, and `points` for
  arrows and lines; and `arrows` (the arrows bound to a shape). Deleted
  elements are left out.
- **`create_drawing`** `{ path, elements, batch_id?, now?, dry_run? }` writes
  a new `.excalidraw.md` (or `.excalidraw`) file in the plugin's saved shape.
  A taken path is refused (`exists`, `equivalent_exists`) and never
  overwritten.
- **`edit_drawing`** `{ path, expected_revision, ops, batch_id?, now?, reason?, dry_run? }`
  applies `add` (`element`), `update` (`id` and the fields to change), and
  `delete` (`id`) in order; later operations see earlier ones. A stale
  revision returns `conflict` with `current_revision`. An edit that changes
  nothing returns `changed: false` and writes nothing. A resend of an applied
  edit (same `batch_id` and inputs) returns its result again with
  `replayed: true`.

Element input is kept simple. `type` is one of rectangle, ellipse, diamond,
text, arrow, or line, and placement is `x`, `y`, `width`, and `height`.
Optional fields are `stroke_color` and `background_color` (CSS colors),
`font_size`, and `text`; on a shape, `text` becomes a centered, bound label.
An arrow or line takes `start` and `end` (element ids, bound so the arrow
follows the shapes when they move or are deleted) or `points`. `id` is
optional on add. The core fills in every field the plugin needs (see
Compatibility rules). New ids, seeds, and timestamps come from `batch_id` and
`now`, so a resent batch plans the same bytes.

Both write tools go through the shared batch write path, like `capture` and
`create_object`: they need `--allow-write` and a batch journal (without
either the tools are not offered, and calling one returns `read_only` or
`batch_unavailable`); write scopes apply (`out_of_scope`); every write is
audited; `dry_run` returns the batch preview; and the batch journal replays
a resend. Errors come back by code: `not_a_drawing`, `missing_drawing`,
`decompress_failed`, `invalid_json`, `invalid_scene`, `element_not_found`,
`duplicate_id`, `invalid_value`, `note_not_found`, `conflict`,
`idempotency_key_reuse`, and `unportable_path`.

## Limits

- Edits typed into the `## Text Elements` lines in Obsidian's Markdown view
  are not read back. The scene is the source, and the section is rebuilt
  from it on the next save; the plugin itself would apply such edits.
- When the scene JSON is rewritten (on a save that changes it), its keys
  come out in alphabetical order and whole numbers may be written as `1.0`.
  The plugin reads both. In a compressed block this is not visible anyway.
- When Excalidraw cannot draw an embed, the plain picture stays, with clean
  lines, and names what it leaves out (images, embedded pages).
- Images inside drawings are shown in the editor only when the scene's
  `files` holds them. Images the plugin keeps only as `## Embedded Files`
  links are not loaded from the vault yet.
- The Excalidraw editor chunk is about 0.57 MB gzip when a drawing first
  opens. The bundled fonts add about 0.5 MB to the build. Excalidraw's CJK
  font (Xiaolai, 13 MB) is not shipped, so Chinese, Japanese, and Korean text
  in a drawing uses the system's fonts.
- The `tools/list` reply grows by about 10 KB with the two write tools'
  element schemas.
- Excalidraw 0.18 asks its CDN (esm.sh) for each font after it loads the
  app's own copy. The Content Security Policy blocks those requests, so
  nothing leaves the app and drawings render from the local fonts, but the
  browser logs the refusals. The web spike accepts exactly those refusals.
- Read-only viewing (`viewModeEnabled` when the vault is read-only) has no
  browser scenario yet.
