# Brief: Grid redesign — a workbook a first-time user can use

Date: 2026-12-21. Owner: Codex (implementation); the user checks before push; the Orchestrator checks screenshots before deploy.
Builds on `docs/briefs/2026-12-20-tables-grid.md` and `docs/design/grid-parity.md`. Code: `packages/ui/src/markdown-grid.tsx`, `grid*.ts`, `sheet*`, `workspace.css`.

## Absolute limits (every role, every brief)

- Never delete the user's data. Never damage the machines.
- Never suspend, reboot or power off the user's machines; no Wake-on-LAN; never cut the network or Wi-Fi; no firewall, router, DNS or VPN changes. If a machine does not answer: stop, push, report.
- Never touch real disks; loop files only. Synthetic vaults only in tests.
- Tokens, keys, setup codes, recovery words and passphrases never appear in status, errors, logs, screenshots, UI or argv.
- No sudo without the user's approval. No paid model calls without the user's approval.
- If a command is refused by an approval gate or a deletion is blocked: do not retry or work around it; list it in the report.
- Stop or delete only processes and files your own task created.
- Heavy jobs only through `scripts/run_heavy.sh` with the shared slots (see Hardware). Never a private lock directory or another way around the slots.
- On the NAS and the build desktop, never touch the services, folders and ports the local operations file lists as the user's or Hermes's.

## Why

The user's verdict on the live Grid: it looks bad and is hard to use. The toolbar is a row of unlabelled icons (two identical up arrows for sorting, a bare word "number", formatting buttons that look disabled, a filter bar that always takes space, unexplained icons). The cell bar shows only "A1" with no visible input. The header row looks like any other row, columns are too wide, grid lines are heavy. Nothing tells a new user what to do.

## Goal

Someone who has never seen the Grid fills a table, adds a row and a column, sorts, filters, switches sheets, and goes back to the note, without help. Inspiration: the Obsidian plugin markdown-spreadsheets (MIT), as inspiration only, not a copy.

## 1. Place

- The Grid opens as a tab in the centre pane, like the drawing editor. No full-screen dialog.
- It closes like any tab. A cell edit in progress is saved on close.

## 2. Toolbar

One row, groups separated by space, every control labelled or with a tooltip:

- Undo / Redo.
- Insert ▾: row above, row below, column left, column right.
- Delete ▾: row, column.
- Sort ▾: A → Z, Z → A.
- Format: bold, italic, strikethrough, code; enabled whenever a cell is selected.
- Filter: a button; the filter bar appears only after it is pressed.
- More ▾: less common actions (column type instead of the bare "number", conditional formatting, import and export).

On a phone, only icons for the most common actions stay visible; the rest go to More ▾.

## 3. Cell bar

The cell address (A1) on the left, a visible input on the right with a placeholder: "Type a value"; in a CSV sheet "Type a value or =formula".

## 4. Grid

- The Markdown table's header row is visually distinct (bold, its own background) and sticks to the top while scrolling.
- Default column width about 120 px; drag to resize; double-click the edge to fit the content.
- Lighter grid lines; readable in light and dark themes.
- An empty table shows a short hint: "Click a cell and type. Enter: next row. Tab: next column."

## 5. Bug

Moving between cells flashes a selection of every cell in between for a fraction of a second, as if Ctrl or Shift were held. Fix it, with a test that fails without the fix.

## 6. A note is a workbook; its tables are sheets

- Opening a table of a note in the Grid shows, at the bottom, a tab for every table in that note, both Markdown tables and `csv` code blocks. Clicking a tab switches sheets.
- A sheet is named after the nearest heading above it; without one, "Table 1", "Table 2", and so on.
- "+ Sheet" adds a new `csv` code block at the end of the note under a new heading.
- **Formulas only in `csv` code blocks**, never in Markdown tables (the user's decision). A formula in a CSV sheet may reference any other sheet of the note by name, e.g. `=SUM('Costs'!B2:B20)`; Markdown-table sheets are read as plain values.
- Markdown-table sheets show no formula input; typing `=` there is plain text.

## 7. Import and export

- Export: the current sheet as CSV; the whole workbook as Excel (.xlsx), one worksheet per sheet.
- Import: a CSV or .xlsx file as a new sheet (a `csv` code block); an .xlsx with several worksheets becomes several sheets. An import never replaces an existing table without confirmation.
- The Excel library loads only when used (its own lazy chunk). It must not add to the base bundle; `WEB_BROTLI_CAP` is never raised.

## 8. Limits

- No change to how an existing table is stored, other than the new sheets and imports above. The grid-growth, conditional-formatting and formula tests keep passing.
- AGENTS.md rules: never commit `apps/web/public/*.wasm`; every bug fix gets a test that fails without it; English only in repo material; no model names in commits or code.

## Done means

- Before/after screenshots: desktop and phone, light and dark, empty and filled table, the sheet tabs, the toolbar menus open.
- A browser probe (Firefox and Chromium, desktop and phone) that walks the Goal scenario, plus sheet switching, a cross-sheet formula in a CSV sheet, and a CSV and .xlsx round trip on a synthetic vault.
- The user checks the result before it is pushed; the Orchestrator reviews the screenshots before deploy.
