# Brief for Codex: tables and the Grid view (user UI check, December 20, wave 2)

/goal Redesign the two table experiences the user rejected: (1) Markdown tables in the note edit in place like Obsidian's (no full-size buttons for basic actions); (2) the full-screen Grid view becomes an adaptation of the user's own Obsidian plugin `github.com/ondreu/markdown-spreadsheets`, with formulas working only in CSV tables. Branch `codex/tables-grid-1220` from current `main`.

Absolute limits (verbatim from AGENTS.md):

- Never delete the user's data. Never damage the machines.
- Never suspend, reboot or power off the user's machines; no Wake-on-LAN; never cut the network or Wi-Fi; no firewall, router, DNS or VPN changes. If a machine does not answer: stop, push, report.
- Never touch real disks; loop files only. Synthetic vaults only in tests.
- Tokens, keys, setup codes, recovery words and passphrases never appear in status, errors, logs, screenshots, UI or argv.
- No sudo without the user's approval. No paid model calls without the user's approval.
- If a command is refused by an approval gate or a deletion is blocked: do not retry or work around it; list it in the report.
- Stop or delete only processes and files your own task created.
- Heavy jobs only through `scripts/run_heavy.sh` with the shared slots (see Hardware). Never a private lock directory or another way around the slots.
- On the NAS and the build desktop, never touch the services, folders and ports the local operations file lists as the user's or Hermes's.

You run in a cloud sandbox: ignore `scripts/run_heavy.sh` and the Hardware section, run tools directly; the absolute limits still apply.

## Read first

`AGENTS.md` (including "Speed mode"), `docs/design/conventional-ui.md`, the plugin repository `github.com/ondreu/markdown-spreadsheets` (README, its grid, formula, keyboard and phone code; it is the user's own MIT-or-compatible work — check its licence and keep its notice if you copy code), Frostflake's current table and grid code: `packages/ui/src/markdown-grid.tsx`, `grid.ts`, `grid-controls.tsx`, `grid-tools.ts`, `grid-parity.ts`, `sheet.tsx`, `sheet-state.ts`, `csv-fence.ts`, the sheets core (`crates/pkm-sheets*`, `apps/web/src/core.ts` `loadSheets`), and the existing table/CSV docs in `docs/`.

## Requirements

1. **Tables in the note** (Markdown tables inside the editor), like Obsidian: click into a cell and type; Tab/Shift+Tab move between cells, Enter moves down (adding a row at the end); add/remove rows and columns from small hover controls at the edges and a right-click/handle menu (insert above/below/left/right, delete, move, align); column drag to reorder; no full-size toolbar buttons. Output stays plain GFM, byte-preserving outside the edited cells.
2. **Grid view** (full screen) adapts `markdown-spreadsheets`: infinite grid with letters and numbers, frozen header, resizable columns, formula bar, Excel keys, fill handle and series, selection with status-bar sum, suggestions (`[[`, `#`, column values), rows/columns insert/duplicate/delete/move by dragging, sheet tabs when a note has several tables, cells rendered as the note renders them, long-cell editor, phone layout as in the plugin. It opens from the table's handle/hover button and for `.csv`/`.tsv` files.
3. **Formulas only in CSV**: in a CSV/TSV table (file or `csv` fence) formulas evaluate through the existing sheets core; in a Markdown table a cell starting with `=` is plain text (the Grid says so in one short line when a user types `=` there, with a "Convert to CSV" action that uses the existing conversion). Conditional formatting rules from the plugin are welcome where they keep the note plain Markdown (`%%cf …%%` comment + formats written into cells).
4. Remove the old Grid UI and its full-size buttons entirely; keep the file formats and conversions (`convert_table_to_csv`, `convert_csv_block_to_table`) working.

## Files and area

`packages/ui/src/markdown-grid.tsx`, `grid*.ts(x)`, `sheet*.ts(x)`, `csv-fence.ts`, new grid components, their CSS, `packages/ui/tests/**`, `scripts/web_*.mjs` probes for tables/grid. Not: `rich-editor.tsx`, `block-controls.tsx`, `slash-menu*`, `format-bar.tsx`, `comments.tsx`, `properties.tsx` (a Claude session is polishing the editor on `claude/editor-polish-1220`; if the in-note table needs a hook in `rich-editor.tsx`, add the smallest possible extension point and list it in the report); `crates/**` only if the sheets core needs a binding (report it).

## Tests

Unit tests for the table model operations (insert/delete/move row/column, alignment, byte preservation of the rest of the note), the Grid keyboard model, the series fill, the CSV-only formula rule. A browser probe `scripts/web_tables_grid_probe.mjs` wired into `scripts/web_checks.sh`: in-note table editing and the Grid on OPFS × 1440x900 and 412x915 × light and dark, a CSV file with formulas, a Markdown table where `=` stays text, multi-table sheet tabs. Keep every existing probe green; list each assertion you change. Every bug fix has a test that fails without it.

## Verification

In your sandbox: Node tests, `tsc`, probes if Playwright is available, `cargo test` for any crate you touch. `WEB_BROTLI_CAP` (570,000) is never raised: the Grid is a lazy chunk. Push to `codex/tables-grid-1220` after each step; the Orchestrator opens the PR.

## Report

Branch plus full SHA; per requirement done / partial / not done with `file:line`; what was adapted from the plugin (files, licence); RED → GREEN test names; refused commands (listed, not retried).
