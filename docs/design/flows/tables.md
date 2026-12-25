# Tables: formulas live only in CSV

Design record for task `frostflake-csv-tables`, written on `iris/csv-tables`
from `origin/main` (`2f8f02e8f6`) before code, following
`docs/design/WORKFLOW.md`. User decisions of December 14 are authoritative;
this document records them together with the builder's calls. English.

## Intent and why

A table in a note should stay a note: portable text that Obsidian and any
editor can open. A spreadsheet should be a CSV file that any sheet editor can
open. Mixing the two — hiding formulas inside Markdown cells as
`value %% =FORMULA %%` — made a Markdown table unreadable outside the app and
gave the Markdown grid a second, invisible editing mode. The user chose CSV
as the single home for formulas and rejected compatibility with the old cell
form (no migration, no tests of old files).

## Decisions (user, December 14)

1. No formulas in Markdown tables, no backwards compatibility. Remove the
   `%% =… %%` cell storage, `pkm_core::table_recalc`, the `recalculateTable`
   host methods and MCP tool, the Markdown grid's formula bar, and their
   tests/docs. A `%% … %%` in a Markdown cell is plain text. Keep
   `pkm-formula`, which CSV uses. Markdown tables keep grid editing, row and
   column operations, sort, alignment and export.
2. A fenced block whose info string is `csv` or `tsv` renders and edits as a
   grid inside the note. A body cell starting with `=` holds a formula;
   values are computed for display and never written. Edits are byte patches
   inside the fence; Obsidian sees an ordinary code block.
3. New CSV/TSV files go to the vault's attachments folder (the existing
   `attachmentFolderPath` rule, default `Attachments/`) and embed as
   `![[name.csv]]`. The embed renders as the same live grid.
4. Asking for a formula in a Markdown table offers "Formulas need a CSV
   table. Convert this table?" with two choices: convert to a CSV block in
   this note (default), or save as a CSV file and embed it. Conversion keeps
   the same cell texts with CSV quoting and is one revision-checked edit.
   Converting back keeps shown values, drops formulas and asks first.
5. MCP: read/edit CSV blocks and files (cells and rows) and convert a
   Markdown table to CSV (block or file) with `dry_run`; remove the Markdown
   recalculation tool.

## Goals, non-goals, anti-goals

- Goals: one formula engine (`pkm-formula`), one grid behaviour on web (both
  stores), Linux desktop and phone, byte preservation outside the edited
  range, one revision-checked write per edit, parity of native/WASM/MCP.
- Non-goals: migrations; reading the old Markdown cell form; a second
  spreadsheet file format; changing the attachments-folder rule.
- Anti-goals: losing a user's bytes; raising `WEB_BROTLI_CAP` (570,000);
  writing computed values back into a CSV or a note; putting heavy code in
  `pkm_web.wasm`.

## Constraints

- Every behaviour gets a test; every edit is a byte patch preserving all
  bytes outside the edited range; synthetic vaults only.
- Heavy code stays in a lazy module: since December 25 `pkm-tables-web`, before
  that `pkm-sheets-web`, which keeps object types and Bases. New ABI functions are
  checked in `scripts/web_sheets_abi.mjs` with zero imports and their own
  `#[unsafe(no_mangle)]` attributes; `pkm_web.wasm` is not enlarged and
  `WEB_BROTLI_CAP` stays 570,000. The lazy sheets module grew from 98,920 to
  115,658 Brotli bytes of real code, so its own cap moved 104,000 -> 120,000,
  mirroring the documented Mermaid precedent.
- Repository changes go through pushed commits, one per step. Gate is GitHub
  CI `check.yml` (6 jobs: check, windows, docker, desktop, web, supply-chain)
  dispatched on the branch and green 6/6 on the final SHA.

## Approaches considered

- **A. Keep formulas in Markdown cells for display and add CSV blocks.**
  Rejected: keeps the invisible cell form the user asked to remove and leaves
  two formula engines in the UI.
- **B. Reimplement formulas in TypeScript for blocks.** Rejected: divergent
  semantics from CSV files and the core; duplicates `pkm-formula`.
- **C. Chosen — one core planner reused everywhere.** `pkm-core` gains a CSV
  block locator/editor and table↔CSV conversion built on the existing
  `sheet::parse`/`sheet::set` and `pkm-formula`. Desktop and MCP call it
  natively; the browser calls the same functions through `pkm-sheets-web`,
  the already-lazy module. The UI reuses one grid component for a CSV file
  and for a block. This keeps semantics, tests and bytes identical across
  hosts without touching the capped `pkm_web` module.

## Design

### Core (`pkm-core`)

- `csv_block.rs`: scan note lines for an opening fence with info `csv`/`tsv`
  (up to three leading spaces, backtick or tilde run, optional trailing
  whitespace) and its matching closing run. A block records the fence range,
  body range, column delimiter (`,` for csv, tab for tsv) and line ending.
  `read` returns the body and its grid; `set_cell` shifts the `sheet::Patch`
  from body coordinates to note coordinates and refuses a replacement that
  would introduce a fence-closing line. Untouched fence, frontmatter,
  wikilinks, comments and line endings are byte-identical.
- `sheet.rs`: add row insert/delete/append patches alongside `set`; all use
  the same one-patch, byte-preserving rule, including quoted cells with
  embedded newlines.
- `table.rs`: remove formula-comment detection, reference rewriting and the
  `%% numbers:` override; keep cell editing, structural edits, numeric sort
  by inference, alignment and export. `%% … %%` is ordinary cell text.
- `convert.rs`: `markdown_table_to_csv(note, unit)` (unescape `\|`, quote with
  `sheet::quote`) and `csv_to_markdown_table(csv, shown_values)` (escape `|`,
  drop formulas). Both are pure and produce exact text for a caller's single
  revision-checked edit.
- `table_recalc.rs` and its tests/fixture are deleted; `recalculate_sheet`
  stays, documented as CSV-only.

### Hosts

- Desktop Tauri commands and MCP tools wrap the core functions; MCP gets
  `read_csv_block`, `edit_csv_block`, `convert_table_to_csv` and
  `convert_csv_block_to_table`, all with `dry_run` where they write, and
  loses `recalculate_table`. Read tools stay available without
  `--allow-write`; write routes are removed from the router in read-only mode
  and mirrored in `scripts/smoke_mcp.py`.
- Browser: exports live in `pkm-sheets-web` (`pkm_csv_block`,
  `pkm_csv_block_edit`, `pkm_markdown_to_csv`, `pkm_csv_to_markdown`, plus
  row operations) and are loaded by the existing lazy `loadSheets()`. All
  `Core` implementations, including `sync-worker.ts`'s `noCore` stub, gain
  the new async methods.
- `NoteHost` gains the same methods as optional async members; new CSV-file
  creation uses the existing `importAttachment` (attachment folder rule) and
  inserts `![[name.csv]]` through the existing note edit path.

### UI

- One `CsvGrid` renders a CSV file and a CSV block: same `fx` bar, formula
  marker, display-only values, keyboard and touch editing. A block passes
  its index and source; a file passes its note source.
- A Markdown table's tools gain **Formulas need a CSV table. Convert this
  table?** with two choices (CSV block in this note — default; CSV file in
  attachments — embed it). The Markdown grid's Recalculate button and
  formula input are gone; typing `=` in a cell opens the prompt.
- A CSV block has **Convert back to Markdown table** behind a confirmation;
  shown values are kept and formulas dropped. Phone layout uses the same
  components and the narrow-width rules already in `packages/ui`.

## Tests and evidence

- Core unit/integration tests: fence detection (LF/CRLF, BOM, tilde, indented,
  unclosed, non-csv info), cell and row byte patches, formula values not
  written, conversion round trips and escaping, stale edits refused.
- Parity: native and WASM JSON compared in `web_sheets_abi.mjs`; MCP smoke
  covers the new tools, dry runs, read-only removal and `smoke_mcp.py`
  expected tool sets.
- Browser: `web_spike` and `web_mobile` on both stores — CSV block edit with
  a formula, both conversion choices, CSV file created in the attachments
  folder and embedded. Desktop: `desktop_window` performs the same four
  journeys in the native window. Screenshots under `test-results`, not
  committed.
- Docs updated in the same change: `README.md` rows, `docs/table-formulas.md`
  (CSV only), `docs/design/PARITY.md`, `docs/verification.md`, `plan.md`.

## Builder calls

- The block planner lives in `pkm-core` (small, reuses `sheet::parse`) but its
  browser ABI lives only in the lazy module; no new workspace member, no lock
  churn, no cap change.
- The delimiter comes from the info string, not inference: a `tsv` block must
  stay tab-separated even when every line has one cell.
- Conversion writes the table's shown text, not its source padding, so the
  CSV is the readable form the user asked for; line endings follow the note.
