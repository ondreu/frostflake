# Full-tab Markdown grid: parity with Markdown Spreadsheets

Design record for `iris/grid-parity`, written from `origin/main` (`aa7fa9172f`).
It follows `docs/design/WORKFLOW.md` and the decisions of December 15. English.

## Intent

The full-tab grid for a Markdown table should feel like a spreadsheet while the
note stays plain, valid GitHub-Flavored Markdown. Every edit is one revision-checked
byte patch over the table's own byte range; nothing outside that range changes.
A user coming from the Obsidian *Markdown Spreadsheets* plugin should recognise
the keys and tools, without giving up our local-first, portable storage.

## Note workbook (December 21 redesign)

**Open grid** opens a document tab in the centre pane. The single-row toolbar
groups history, Copy and Paste, formatting, row and column actions, and the
Calculate, Export and More menus. On a narrow pane the toolbar keeps Undo,
Redo, Copy, Paste and Insert as icons. More holds Delete, Format, Calculate and
Export. The table header has a dropdown on each column for sorting and
filtering. Filtering starts in the chosen column and can search all columns.
The cell bar accepts plain Markdown values or CSV
body formulas, and Enter and Tab move through the sheet. Closing the Grid
or switching sheets waits for the current edit. Markdown headers stay
visible when scrolling, and column edges support resizing and fitting. The
unfiltered, unsorted grid measures the available viewport and displays enough
rows and columns to fill it at their current sizes. Scrolling near its right or bottom
edge adds columns or rows up to 128 columns and 2,000 rows. These empty cells
are display space until edited.

On a roomy pane, Clipboard formats, Freeze above and left, Range, Cells and
Import move onto the toolbar. On the widest panes, Conditional
formatting has a direct toolbar button. More exposes the commands on narrower panes.

Selection works as in a spreadsheet. Shift+arrows, a mouse drag and Shift+click
extend the range. Ctrl/Cmd+arrow goes to the end of the filled cells or to the next
filled one, and never past the data; with Shift it selects. Home, End, Ctrl+Home,
Ctrl+End, Page Up and Page Down move, Ctrl+A selects the data, and a column letter
or row number (Ctrl+Space, Shift+Space) selects its line. In a sorted or filtered
view the keys follow the shown order and a range stays in one row, so that no
edit reaches rows that are out of sight.

Copy uses TSV. **More → Clipboard formats** also copies the selected range
as a GFM table or an HTML table with a TSV fallback. The first selected row
becomes the header of a copied GFM table. Paste reads a clipboard HTML table
when present, then recognises a standalone GFM table or reads TSV. HTML table
cells carry bold, italic, strikethrough and code as Markdown markers. A pasted
range writes through the same single undoable edit as a TSV paste.

The workbook lists the note's Markdown tables and CSV fences in source order.
A uniquely named nearest heading supplies the sheet name. Sheets that share
a heading or have none use their numbered Table names. **+ Sheet** and file
imports append CSV fences under new headings. An XLSX import gives each
worksheet its own sheet and adjusts internal references when a heading
needs a distinct name.

CSV formulas can use a sheet qualifier, for example
`=SUM('Costs'!B2:B3)`. The shared evaluator follows dependencies across the
note and treats Markdown table cells as plain values. The cell contains the
formula text and the Grid displays its computed value. A standalone CSV
file reads the CSV files beside it the same way (December 25).

CSV export takes the current sheet, with values or formula texts as chosen, and says first which
texts begin with `=`, `+`, `-` or `@`, which other programs may run. XLSX export takes every sheet and renders
bold, italic, strikethrough and inline code as Excel rich text while preserving
formulas in CSV sheets. XLSX import restores those styles as Markdown markers
in CSV text. The workbook's Excel codec loads only when an XLSX action uses
it, and the web service worker caches the codec after its first request. This section supersedes the older full-screen and workbook rows below.

## One grid, as in Excel (December 23)

A CSV file, a CSV block and a Markdown table open in one grid
(`markdown-grid.tsx`; `csv-grid.tsx` connects it to a CSV file or block).
Where this section differs from the ones above, it wins. Formulas stay in CSV only.

- **Typing** shows in the cell and in the bar at once; there is no Edit button.
  F2 or a double click puts the caret into the text. In a cell that was only
  selected, an arrow ends typing and moves on. Long text has its own editor at
  the end of the bar.
- **Selecting.** A click on a letter, a number or the corner takes the whole
  line or all data; Shift extends, Ctrl/Cmd adds. The active cell stays where
  it is while a range grows. Moving and filling need one block.
- **Moving.** The edge of the selection drags it to another place, on a phone
  the dot at its top left. When something would be replaced, the grid asks.
  Formulas that read the cells follow them.
- **Filling.** The corner handle continues a series; formulas shift.
- **Writing a formula.** A click or a drag over cells puts in the reference,
  and the cells it reads are outlined. Functions are suggested with their
  arguments, and the argument at the caret is bold.
- **Insert total…** never writes over a number: the user picks an empty cell
  outside the ones being added. A CSV cell gets `=SUM(…)`, a Markdown cell the value.
- **Freeze above and left** keeps what is above and left of the active cell.
- **Undo** takes back one action, also one that wrote many cells. While the file
  is exactly as the action left it, every byte comes back.
- A change is not written when the table changed elsewhere meanwhile.
- Cells show inline Markdown; a formula's value is text.
- In a note, a CSV table has the handles, menus and keys of a Markdown table.

`scripts/web_csv_grid.mjs` tries each of these in a browser, on desktop and phone.

## Source and licence (inspiration only)

- Public README and manifest of `ondreu/markdown-spreadsheets`, version 0.16.0,
  Git commit `41f4752134cc6ac213e528cc210829a84203ae6d` (local reference copy).
- Licence: **MIT**, `Copyright (c) 2026 ondreu`. Its text is in that repository's
  `LICENSE`. We record the licence and list features from the public docs only.
- No plugin code, styles or long text were copied into Frostflake. Feature names
  and key bindings describe behaviour, not expression.

## User decisions (December 15, authoritative)

1. Full grid for Markdown tables, near feature parity with that plugin.
2. **No live formulas** in Markdown tables (confirmed by `docs/design/flows/tables.md`);
   formulas live in CSV tables.
3. **Filter is view-only** — it hides rows in the grid; the note keeps all of them.
4. **Sort is view-only** with an explicit *Keep this order* action that writes the
   sorted row order into the table, as one undoable revision-checked edit.
5. **One-time calculations are allowed**: sum, average, count, min and max of a
   column or a selection, computed once and written as a plain value, undoable.

## Parity list

`HAVE` = already on main; `ADD` = implemented on this branch; `SKIP` = deliberately
not built, with the reason. The "where" column names the shared code or planner.

| Plugin feature | Ours | Where / reason |
| --- | --- | --- |
| Dedicated full-tab grid per table | HAVE | `MarkdownGrid` in `packages/ui/src/markdown-grid.tsx`, opened by the full-screen button in `TableGrid`. |
| Grid stays plain Markdown; no sidecar state | HAVE | `pkm_core::table::plan_table_edit` writes byte patches; every host uses it. |
| Cell editing, formatted cells shown, raw Markdown on edit | HAVE | `TableGrid`/`MarkdownGrid` cell bar; inline `InlineView`. |
| Arrows move; Shift+arrows extend a range | ADD | Pure selection model plus grid key handling. `arrow`/`extend` in `grid-parity.ts`. |
| Ctrl/Cmd+arrows jump to the edge of data; Home/End | ADD | Same model, bounded by the table's real rows/columns. |
| Tab / Shift+Tab and Enter / Shift+Enter move | ADD | Full grid previously had arrows and Enter-to-edit only. |
| F2 / double-click to edit; Escape cancels | HAVE | `CellBar` and `TableGrid` in-place input. |
| Type to replace a cell | HAVE | Cell bar commits on submit or blur. |
| Shift-select a rectangular range | ADD | Anchor/focus selection, `grid-selected` cells, TSV copy of the range. |
| Insert / delete / duplicate / move rows and columns | HAVE | Core ops already exist; exposed in the full grid's Cell actions with keyboard-adjacent buttons. |
| Column alignment (column-level, GFM delimiter) | HAVE | `set_alignment` planner and the full-grid alignment select. |
| Copy / paste a range as TSV (Excel, Sheets, LibreOffice) | ADD | `parseTsv`/`toTsv`, clipboard copy, and paste that writes cells through the existing undoable planner. |
| Undo / redo in the full grid | ADD | Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z / Ctrl+Y and toolbar buttons call the editor's revision-checked history. |
| Sort from a column (view only) | ADD | View-order model; the note is untouched. |
| Keep the sorted order in the table | ADD | Calls the existing core `sort` planner as one undoable edit. |
| Filter by condition or value (view only) | ADD | View-order model keeps the header row and reports how many rows are shown. |
| Status-bar sum / average / count (and min / max) | ADD | One-time calculation panel; a result is inserted as a plain cell value on request. |
| Header row always row 1 | HAVE | Row 0 is the header; structural edits refuse to delete it. |
| Escaped pipes stay one cell | HAVE (ADD in paste) | Core parser honours `\|`; paste escapes literal pipes. |
| Export CSV / Markdown / XLSX | HAVE | Full-grid Export menu; XLSX via the host. |
| Compact table layout preserved byte-for-byte | HAVE | Planners keep each row's pipe and spacing style. |
| Insert table at cursor, several tables as sheet tabs | SKIP | Insert already exists in the slash menu; multi-table tabs need multi-table planners (`Table2!B3`), out of scope here. |
| Live formulas and formula bar in Markdown tables | SKIP | User decision: formulas live only in CSV tables. A one-time calculation is a plain value, not a formula. |
| Conditional formatting, pivot, number-format panel | SKIP | GFM cannot store rule comments or per-cell formats without making the note unreadable; no user decision to add them. |
| Merge a file by key, duplicate-row removal, case/trim tools, split/merge columns | SKIP | One-off data tools, not grid mechanics; each needs its own byte planner and UX decision. |
| Find/replace, go to cell, column suggestions, fill handle/series | SKIP | Note-wide find already exists; these are separate features, not parity of grid mechanics. |
| Hidden columns, resize, wrap, zoom, drag handles | SKIP | Cosmetic state would need sidecar data; GFM has nowhere to keep it. |
| Cross-table references, workbook export | SKIP | Requires multi-table planners; deliberately out of scope. |
| Auto-recalc of a note edited outside the grid | SKIP | No formulas in Markdown tables; nothing to recalculate. |

## Constraints carried into implementation

- `pkm_web.wasm` is not enlarged and `WEB_BROTLI_CAP` stays at 570,000. No new
  core ABI export; interaction logic lives in the shared UI module, which is
  compiled into the already-shared bundle. No new heavy Rust code.
- Glacier semantic tokens (`--color-*`, `--space-*`), 8px gaps, both themes and
  both densities; desktop 1440x900 and phone 412x915 are exercised with real
  screenshots. New strings use stable `grid.*` i18n keys with English defaults.
- Every bug fix has a test that fails without it. Byte preservation is tested
  against the core planners, and the grid journey is exercised in Playwright
  and in the desktop window.
- Verification is GitHub CI `check.yml` 6/6 (check, windows, docker, desktop,
  web, supply-chain) on one final SHA that contains `origin/main`.

## Grid polish (December 21)

- **Long-cell pop-out editor.** A cell longer than one line (over 48 characters
  or carrying a pasted line break) opens in a pop-out textarea above its
  neighbours instead of the one-line cell bar, adapted from the growing cell
  editor in `markdown-spreadsheets` (`GridHost.beginEdit`/`sizeEditor`). Enter
  inside the pop-out textarea is flattened to a space on save, so the note
  remains a valid single-line GFM row elsewhere; Escape cancels, Ctrl/Cmd+Enter
  saves. The cell bar also has an explicit pop-out button for any cell.
- **Conditional formatting** follows the plugin's note-as-source rule: the rule
  is an ordinary Markdown comment in the first cell of its range, for example
  `%%cf F2:F9 > 1000 bold%%`, and matching cells get inline Markdown (`**…**`,
  `*…*`, `~~…~~`, `` `…` ``, `==…==`). Comparisons are `>`, `>=`, `<`, `<=`, `=`,
  `<>` and `contains`; the pass is idempotent, a numeric rule leaves text cells
  alone, and a cell that stops matching loses only the mark the rule wrote. The
  rule comment records the cells it marked after the format, each with a
  fingerprint of the text it wrote (`… bold @B3~1s9kf2,B4~0a1b2c`); a mark is
  removed only while the cell still holds exactly that text, so a user-typed
  mark (in the grid, in the source, or on a cell the rule once marked) stays
  byte-identical; a
  rule value is escaped (`\|` for a pipe, `\%` for a percent) so it never
  splits a table row or closes the `%%` comment early. The parser and apply pass
  live in `packages/ui/src/grid-conditional.ts` with the plugin's MIT notice;
  the editor writes through the existing table cell batch planner, so no host or
  core write path changed.
