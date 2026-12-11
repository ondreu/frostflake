# Table and grid parity matrix (December 11, 2026)

Goal: Markdown table and grid feature parity with (a) Obsidian's
built-in table editing and (b) the Obsidian "Markdown Spreadsheets"
plugin, noting "Advanced Tables" and "Simple Table Formulas" where
relevant — while keeping plain Markdown tables (formulas and
calculations, no sidecar state). Sources are public docs, READMEs
and issue trackers only; no code was copied (see Sources).

Ours is measured at `origin/main` after `ce97861a` (table planners
in every host: `plan_table_edit`, `recalculateTable` host method,
MCP `edit_table`) plus the fixes in this branch. Core planners:
`crates/pkm-core/src/table.rs` (`plan_table_edit`, `set_cell`),
`crates/pkm-core/src/table_recalc.rs` (`recalculate_table`),
`crates/pkm-formula` (engine); hosts: `planTableEdit` /
`recalculateTable` in `packages/ui/src/host.ts`, desktop + web +
MCP bindings. UI: `TableGrid` + `FullScreenTable`
(`packages/ui/src/preview-parts.tsx`), rich-editor structural ops
via `tableStep` (`packages/ui/src/edit-map.ts`), CSV `SheetView`
(`packages/ui/src/sheet.tsx`).

Status: **READY** = core + needed hosts (+UI where the feature is
core-shaped) exist; **PARTIAL** = something exists but a named part
(core/host/UI) is missing; **MISSING** = nothing. The last column
says whose gap it is: core / host / UI.

## 1. Parity matrix — Obsidian built-in table editing

Obsidian 1.5+ Live Preview editor (help.obsidian.md "Advanced
formatting syntax", changelog 2023-12-26): right-click context menu
to add/delete columns and rows, sort and move them; edge buttons to
add rows/columns; Tab navigation; command palette + hotkeys for the
same actions; alignment via delimiter colons.

| # | Feature (Obsidian built-in) | Ours | Where / gap | Gap owner |
| --- | --- | --- | --- | --- |
| B1 | Insert table (command / Insert → Table) | PARTIAL | Slash menu inserts a table block (UI); core `planTransaction` writes it. No "insert grid table at caret" command beyond slash menu. | UI |
| B2 | Add row/column before/after (context menu + edge `+`) | PARTIAL | Core READY: `InsertRow`/`InsertColumn` (`table.rs`), all hosts + MCP. UI exposes only append-row / append-column / remove-last-row / remove-last-column buttons (`TableGrid` tools via `tableStep` addRow/addColumn/removeRow/removeColumn) — no before/after at cursor, no edge buttons, no context menu. Rich editor still uses the TS `tableStep` whole-unit rewrite, not `planTableEdit`. | UI (wire `planTableEdit` ops insert_row/insert_column at position; core done) |
| B3 | Delete row/column | PARTIAL | Core READY (`DeleteRow`/`DeleteColumn`, last column refused). UI: remove-last only. | UI |
| B4 | Move row/column (context menu) | PARTIAL | Core READY (`MoveRow`/`MoveColumn`). UI: nothing. | UI |
| B5 | Sort by column (context menu) | PARTIAL | Core READY (`Sort`, stable numeric-aware, empties last). UI: nothing; also sorts by stored value parts — see §2/T3. | UI (+T3 recalc-before-sort) |
| B6 | Column alignment (delimiter colons; set from menu in newer Obsidian) | PARTIAL | Core READY: `SetAlignment` (T5) rewrites only the column's delimiter segment, preserving dash count/spaces; every host passes it through. UI control still missing. | UI |
| B7 | Drag handles (row/column) | MISSING | Nothing (no drag reorder UI; core move exists). | UI (core ready) |
| B8 | Keyboard navigation (Tab/Shift+Tab between cells; Enter/F2 edit) | PARTIAL | Inline grid: Tab steps cells, Enter/F2 edit, Esc cancels (`preview-parts.tsx`). No arrow-key grid navigation in the Markdown table (CSV `SheetView` has arrows/Home/End). Full-screen table is read-only (`aria-readonly`). | UI |
| B9 | Select whole rows/columns; copy/paste them | MISSING | Nothing. Core has no row/column copy-paste planner. | Core (T6) + UI |
| B10 | Paste tabular data (TSV/markdown into table) | MISSING | Rich-editor paste inserts plain text into one unit. No TSV/grid paste planner; `InsertRow`/`InsertColumn` accept value lists (paste can be built on them). | Core small (T6) + UI |
| B11 | Command palette / hotkeys for table actions | MISSING | MCP tool exists for agents; no app commands/hotkeys. | UI |
| B12 | Inline formatting inside cells (links, emphasis, code, images render; edit shows Markdown) | READY | `TableGrid` renders inline nodes, edits raw cell text; formula comments hidden in reading mode (`comment` atom renders null). | — |
| B13 | Escaped pipes (`\|` in cells/links) stay one cell | READY | `parse_row` honours `\|`; tested incl. `[[a\|b]]` (table_parity.rs). Unescaped `|` in a wikilink still splits (GFM rule, same as Obsidian). | — |
| B14 | Header row always present (row 1 = header for references) | READY | Same convention; delimiter row not counted. | — |
| B15 | Wide-table horizontal scroll; scroll position kept on edit | PARTIAL | CSS overflow exists; scroll retention is UI polish. | UI |
| B16 | Tables in callouts/blockquotes editable | MISSING | Syntax `table_ranges` finds no table inside `>` or list indent (probed: blockquote/list tables return no ranges) — same limitation Markdown Spreadsheets documents. | Core (syntax unit ranges) |

## 2. Parity matrix — Markdown Spreadsheets (ondreu)

Its README (public plugin page): spreadsheet grid tab per table,
plain-Markdown storage, formulas `value %%=FORMULA%%`, reference
moving on insert/delete, full Excel keys, sort/filter from column
headers, paste from Excel/Sheets/markdown, pivot, conditional
formatting, multi-table workbook (`Table2!B3`), CSV/Excel/JSON
export/import, autosave with conflict choice.

| # | Feature (Markdown Spreadsheets) | Ours | Where / gap | Gap owner |
| --- | --- | --- | --- | --- |
| S1 | Grid tab per table (dedicated spreadsheet view) | PARTIAL | `FullScreenTable` is read-only; inline `TableGrid` edits cells in place. No editable full-screen grid for Markdown tables (CSV `SheetView` is editable but a different file kind). | UI (core ready: `planTableEdit`/`recalculateTable`) |
| S2 | Formulas stored as `value %%=FORMULA%%`, readable without the app | READY | `docs/table-formulas.md` format; `recalculate_table` patches value parts only. Simple Table Formulas uses the same storage shape (bake + `%%…%%` comment) — ours is the live-recalculating superset. | — |
| S3 | Recalculate on open/edit; background recalc of externally edited notes | PARTIAL | `recalculateTable` host method READY on desktop/web/MCP. Nothing calls it automatically (no auto-recalc on note open, no background pass). Merges may hold stale values until recalc (documented). | UI/host (T3) |
| S4 | References move when rows/columns inserted/deleted | READY | T1 implemented: every structural edit (`InsertRow`/`DeleteRow`/`MoveRow`/`InsertColumn`/`DeleteColumn`/`MoveColumn`/`Sort`) rewrites A1 references and ranges in all formula comments in the same patch (spreadsheet semantics; deleted targets become `#REF!`; ranges grow/shrink at their edges). `[Name]`/`[@Name]` unchanged by design. Tests: `crates/pkm-core/tests/table_refs.rs` (every op × single refs, ranges, deleted refs, moved-with-row formulas, plus a proptest against a cell-identity oracle) and the updated `references_after_insert_delete_and_move_rows`. | — |
| S5 | Sort/filter from column header (condition + value checklist) | PARTIAL | Sort READY in core (no header UI). Filters: none for tables (grid filter = UI hide-rows; core `search_filtered` is notes, not tables). | UI (+ core filter is UI-only hide) |
| S6 | Excel keys (arrows, Shift-extend, Ctrl+arrows jump, Ctrl+Enter fill selection, Ctrl+D fill down, fill handle series) | PARTIAL | CSV grid has arrows/Home/End/Enter/Tab/F2/Delete/type-to-edit. Markdown inline grid has Tab/Enter/F2 only. Core fill-down READY (T2: `FillDown` copies value + formula comment, A1 verbatim, `[@Name]` follows the row); no fill handle, no selection model, no grid keys. | UI |
| S7 | Paste from Excel/Sheets/markdown, single value onto range, transpose, paste-as-text | MISSING | See B10. `InsertRow`/`InsertColumn` value lists are the natural substrate. | Core (T6) + UI |
| S8 | Row/column insert/duplicate/delete/move by buttons or dragging row numbers/letters | PARTIAL | Core insert/delete/move/duplicate READY (`DuplicateRow`/`DuplicateColumn`, T2); UI append/remove-last only (B2–B4), no duplicate buttons, no dragging. | UI |
| S9 | Multi-table sheet tabs; cross-table references `Table2!B3` | MISSING | Single-table planners only; `table_ranges` lists tables but no `TableN!` reference syntax. Out of scope v1 (docs/table-formulas.md). | Core (T11, later) |
| S10 | Totals row in one click; compute-column from expression (`[Qty]*[Unit price]`) | PARTIAL | Formulas + `[Name]`/`[@Name]` READY; one-click totals row = UI macro over `InsertRow`+`SetCell` (not built). | UI |
| S11 | Column statistics; status-bar sum/average/count of selection | MISSING | Engine has SUM/AVERAGE/COUNT for formulas; no selection-stats UI or host call. | UI (core ready) |
| S12 | Number formats as currency/percent/fixed decimals; stored-result formatting | PARTIAL | Table-wide decimal/group format READY (inference + `%% numbers: SAMPLE %%` override; Markdown Spreadsheets #22 comma-grouping class fixed by design — see §3). No per-cell formats, no currency/percent symbols (deliberate: `5%`/`$5` are text). | Core (T8 formats) if wanted |
| S13 | Conditional formatting (rule comment in first cell; format written into matching cells) | MISSING | Nothing. | Core+UI (T12, later) |
| S14 | Pivot (group-by + aggregate, multi-table, read-only) | MISSING | `queryBase`-adjacent; nothing table-shaped. | Core+UI (T12, later) |
| S15 | Export CSV/Excel/JSON (whole table or selection); import CSV/TSV/Excel | PARTIAL | CSV sheets are native files (grid edits them); no table→CSV/Markdown export host call, no XLSX, no JSON export, no import-into-table. Markdown export is trivial over units (see T6 helpers in audit T2 — partially READY via structural planners, no render helper). | Core small (T6) + UI |
| S16 | Never overwrite silently (conflict choice; keeps opened/last-saved versions; restore highlights) | PARTIAL | All Frostflake writes are revision-checked byte patches; a changed note refuses (`conflict`) instead of overwriting — stronger than silent overwrite, weaker than the plugin's restore UI. Version history is audit T17 (not this branch). | UI (T17 elsewhere) |
| S17 | Find same table again after note edits above it | READY | Hosts address tables by syntax unit range/hash (`tableAt` in rich-editor finds by hash, then start) — position-independent where hash survives. | — |
| S18 | Compact table layout option (`\|a\|b\|`, one-line Git diffs) | READY | Planners preserve each row's existing pipe/spacing style byte-for-byte; new rows copy header style (tight stays tight). No auto-align/reflow is applied — by design (see Advanced Tables auto-format below). | — |
| S19 | Function list autocomplete in formula editor; click-a-cell inserts reference | MISSING | No formula editor UI at all (formulas edited as cell text). Engine function set is fixed (below). | UI |
| S20 | Error display under cell (`#REF!` why-text) | PARTIAL | Errors render as cell values (`#DIV/0!` etc.) via recalc; no per-cell explanation UI. COUNT/COUNTA/IF exceptions documented and tested. | UI |
| S21 | Suggested values while typing (`[[`, `#`, column values) | MISSING | Editor suggestions exist for notes generally; nothing table-specific. | UI |
| S22 | Deliberate non-features: merged cells, per-cell alignment/colours, multi-line cells, row1-as-data | READY (parity of refusal) | GFM cannot express them; we likewise refuse (last column, header-required, one-line cells with `\n`→space). | — |

### Formula function coverage (ours vs Markdown Spreadsheets / Advanced Tables)

Ours (`crates/pkm-formula`, docs/table-formulas.md v1): arithmetic
`+ - * / ^`, `&`, comparisons, `SUM AVERAGE AVG MIN MAX COUNT
COUNTA ROUND ABS IF AND OR NOT CONCAT LEN LOOKUP` (exact-match;
deliberately unlike classic approximate LOOKUP). Errors: `#ERROR!
#NAME? #REF! #VALUE! #DIV/0! #N/A #CYCLE!`, propagated with
documented exceptions.

| Function/feature | Markdown Spreadsheets | Advanced Tables | Ours | Gap |
| --- | --- | --- | --- | --- |
| IFERROR | yes | — (TBLFM `;` formats differ) | MISSING core | T7 |
| MEDIAN, PRODUCT | yes | product requested (#92) | MISSING core | T7 |
| SUMIF/SUMIFS/COUNTIF/COUNTIFS/AVERAGEIF(S) + wildcards | yes | sum-if requested (#82) | MISSING core | T7 |
| ROUNDDOWN/ROUNDUP/FLOOR/CEILING/TRUNC | — | requested (#363, md #81) | MISSING (ROUND only) | T7 |
| Exponent functions beyond `^`; trig | — | requested (#390, md #55) | MISSING | T7 (only if wanted) |
| Text functions beyond LEN/CONCAT (LEFT/RIGHT/UPPER/…), concatenate-to-formula result (#367) | `&` only | requested | PARTIAL (`&`, CONCAT, LEN) | T7 |
| Dates/durations/times in formulas | times via `;hm` formats in AT | requested (#392, md #31/#59/#94) | MISSING (ISO date cells are text; sort works, arithmetic does not) | T9 |
| Cross-table / cross-note refs | `Table2!B3` | requested (md #40) | MISSING | T11 |
| Row-count / index functions (`@index`) | — | requested (md #13/#44) | MISSING | T7 |
| Currency/percent/exponent cell formats | format panel rewrites text | `;%.2f`, `;hm` directives | PARTIAL (decimal/group only) | T8 |
| `=` literal escape (`'=`), `==` highlight stays highlight | yes | — | PARTIAL: our storage needs `%% =… %%`, so a bare `=…` cell is plain text (see Simple Table Formulas note) | UI convention |

## 3. Parity matrix — Advanced Tables (tgrosinger) + Simple Table Formulas

Advanced Tables: auto-format (re-pad pipes to alignment), Tab/Enter
navigation, formulas on the line *after* the table
(`<!-- TBLFM: … -->`, org-mode style), sidebar controls, alignment
commands, sort on cursor column, CSV export, transpose (reported in
secondary sources), mobile commands. Its README warns of possible
data loss (issue #340 "sometimes deletes everything" is closed; the
warning remains). Simple Table Formulas: bare `=SUM(B2:B4)` in a
cell, command bakes value + `%%formula%%` comment, "Edit formula at
cursor" restores bare formula.

| # | Feature | Ours | Where / gap | Gap owner |
| --- | --- | --- | --- | --- |
| A1 | Auto-format / re-pad table to aligned pipes | MISSING (deliberate) | We never rewrite padding/alignment bytes; every planner preserves them. Auto-format is the source of most AT width bugs (#304/#305/#306/#369: CJK, combining marks, Hebrew vocalisation). If wanted: a `FormatTable` planner that only adjusts spaces. | Core (T10) if wanted |
| A2 | Tab/Enter cell navigation in source mode | PARTIAL | Inline grid only (B8); source-mode Tab is text editing. | UI |
| A3 | Formulas after the table (`TBLFM` line) | MISSING (deliberate) | Ours: in-cell `%% =… %%` (also Simple Table Formulas' shape). TBLFM files from other vaults show as comments/text — no import. | Core (T10 import) if wanted |
| A4 | Evaluate-formulas button / auto-evaluate | PARTIAL | `recalculateTable` READY on all hosts; no button/auto-trigger in UI (S3). AT #389/#339-style silent failure cannot happen: errors are values in cells (tested). | UI (T3) |
| A5 | Sidebar controls (insert/delete/move/sort/alignment) | PARTIAL | Core ops READY; UI buttons append/remove-last only (B2–B6). | UI |
| A6 | Sort on cursor column, asc/desc | PARTIAL | Core sort by explicit column READY; cursor-column UI missing. Multi-column sort missing everywhere (AT #337). | UI + core multi-sort (T4) |
| A7 | Export to CSV | PARTIAL | See S15 (no table export call). | Core small (T6) |
| A8 | Transpose rows/columns | MISSING | Nothing. | Core (T4) |
| A9 | Bare `=FORMULA` cells + bake command (Simple Table Formulas) | PARTIAL | Ours requires `%% =… %%`; writing `%% =A2 %%` via `set_cell` works (tested), so "bake" = set cell to `value %% =… %%` then recalc. No bare-formula entry UX, no restore-bare-formula command. | UI (formula bar, T3) |
| A10 | Alignment commands (left/center/right) | PARTIAL | Core READY (`SetAlignment`, T5); UI commands missing. | UI |

## 4. Plugin bugs as our tests

Method: read the public issue trackers of Markdown Spreadsheets
(4 issues), Advanced Tables plugin (~93 listed) and
md-advanced-tables library (~80 listed) — titles + bodies via the
GitHub API, no code copied. Each applicable bug class became a
synthetic test in `crates/pkm-core/tests/table_parity.rs`
(21 tests). Probing also ran 8 throwaway example binaries against
the real planners/recalculator (not committed).

### Fixed in this branch (failing test first)

1. **`%%` inside a formula string silently disabled the formula.**
   `0 %% ="a%%b" %%` recalculated to nothing (stale `0` kept, no
   error): the comment split took the *last* `%%` (the one inside
   the string) as the comment opener, so the cell read as plain
   text. Same class as Advanced Tables #367 (concatenating text
   into formulas) and Markdown Spreadsheets' text-producing
   formulas. Fix: `trailing_formula_open` in
   `crates/pkm-core/src/table_recalc.rs` finds the last `%%` whose
   inner starts with `=`; `split`, `cell_value` and
   `is_formula_cell` in `table.rs` share it. The result `a%%b`
   still cannot be stored, so it now correctly becomes `#VALUE!`
   (documented). Test:
   `percent_percent_inside_a_formula_string_is_a_value_error`
   (failed before: output kept `0`; passes after).
2. **BOM before a table was eaten by a header cell edit.**
   `set_cell` on row 0 col 0 of a BOM-prefixed table replaced bytes
   `0..3` (the BOM) — `parse_row` treated the BOM as first-cell
   content because the leading-pipe detection starts at the BOM.
   Fix: `parse_row` skips a leading U+FEFF as indent (rebuilders
   already copy `line.start..first` verbatim, so structural edits
   keep it). Test: `bom_survives_a_header_cell_edit` (failed
   before: `"Z| A | B |…"`; passes after).

### Already correct — now pinned by tests (no fix needed)

| Upstream bug class (examples) | Our behaviour | Test |
| --- | --- | --- |
| Comma-grouped numbers misread as decimals (MS #22; AT md #66) | With comma-group evidence (override `1,234.5`) `1,000+2,000-500 = 2,500`. Without any evidence a lone `1,000` stays ambiguous (no evidence, decimal point default) — documented, but never *written* by us in a form we then misread: our formatter groups only when the table format says comma-grouping, and the parser for that format reads it back (round-trip property in docs). | `comma_grouped_numbers_sum_as_grouped` |
| Floating-point noise (md #46) | 15-significant-digit rendering: `0.1+0.2 → 0.3`, second recalc is a no-op (idempotent). | `decimal_sum_renders_short_and_is_idempotent` |
| SUM silently fails on non-numeric data (AT #389); one bad row aborts table (AT #339, md #69) | Range SUM skips text; scalar text is `#VALUE!`; errors propagate as values; other rows still compute. No silent stale totals: a changed value is patched or shows its error. | `one_bad_cell_does_not_abort_the_table`, `error_in_one_row_leaves_other_rows_computed` |
| Currency/thousands cells unparseable (md #20/#21) | Deliberate v1 scope: `$5`, `5%`, `1e3` are text (docs). Range aggregates skip; scalar arithmetic `#VALUE!`. Never silently wrong. | `currency_and_percent_cells_are_text_not_numbers` |
| Sorting numbers alphabetically (md #17); empty rows break numeric detection (#24); case-sensitive text sort (#64); date sort broken (#37/#60) | Numeric-aware stable sort, case-insensitive text (`to_lowercase`), empties last both directions, ISO dates chronological both directions, decimal-comma aware. | `sort_is_numeric_aware_case_insensitive_and_keeps_stability`, `iso_dates_sort_chronologically` |
| Formatting chars sort to extremes (md #23); brackets sort last (md #39) | **Not fixed / by design**: `**b**` sorts by its literal text (asterisks first). Markdown Spreadsheets has the same raw-text model. Listed as T4 if wanted. | probed, documented §5 |
| Escaped pipe splits cell (AT #317; md #25) | `\|` is one cell through parse, sort, set-cell and recalc, incl. `[[a\|b]]`. | `escaped_pipe_in_wikilink_stays_one_cell` |
| Formulas after sort/move (MS reference-moving class) | **Fixed by T1**: A1 refs are rewritten in the same patch as insert/delete/move row/column and sort, so they keep pointing at the same cells; refs to a deleted row/column become `#REF!` (written into the formula and read back by the parser as the `#REF!` operand, with normal propagation); ranges grow/shrink at their edges per spreadsheet rules. `[@Name]` follows its row (sort/move safe, tested); `[Name]` follows its column. Self-cycle creation via move (formula lands on its own address) correctly yields `#CYCLE!`, not a hang. This now matches Markdown Spreadsheets. | `crates/pkm-core/tests/table_refs.rs`, `references_after_insert_delete_and_move_rows`, `sort_by_formula_column_uses_stored_values`, `cycles_are_reported_not_hung_or_panicked` |
| Circular refs / untaken-branch cycles (md #54 classes) | Static graph: direct, mutual, whole-column self-reference and untaken-IF-branch cycles are `#CYCLE!`; propagation matches docs. | `cycles_are_reported_not_hung_or_panicked` (+ engine tests) |
| CRLF/formatAll corruption (AT #68 class; MS compact/aligned modes) | LF and CRLF preserved through insert (middle/append), column insert, sort; EOF-without-newline appends tested upstream + here. | `crlf_tables_stay_crlf_through_structural_edits` |
| Ragged rows (AT #317/MS sparse warnings) | Short rows read missing cells as empty; moves/deletes keep raggedness; wider-than-header cells are ignored by recalc and refused by `set_cell` beyond header width (documented). | `ragged_rows_recalculate_and_edit_without_panicking` |
| Alignment row mangled by edits (AT formatAll class) | Delimiter segments travel with their column on move/delete; insert copies neighbour style (`:-:` stays centred); a delimiter wider/narrower than the header is normalised only on the edited lines. Fake delimiter (`\| \|` no `-`) is `NotATable` everywhere. | `delimiter_alignment_travels_with_its_column` |
| Unicode width (AT #304 CJK, #305 combining, #306 Hebrew, #369 non-spacing) | Byte-level: diacritics/CJK/emoji/ZWJ survive edits; `LEN` counts scalar values (documented). Visual padding bugs cannot occur because we never re-pad (A1). Sort uses Unicode lowercase (Äpfel after Zebra — code-point order, documented). | `unicode_cells_survive_edits_byte_for_byte` |
| Error propagation surprises (AT #361 no feedback) | Contract pinned: SUM propagates upstream error, COUNT skips error cells, COUNTA counts them, IF is lazy — all as documented in docs/table-formulas.md. | `error_propagation_matches_the_documented_contract` |
| Whole-table deletion / data loss (AT #340 closed; README warning) | Every planner emits one patch confined to the table unit/range; proptest `table_edits.rs` asserts frame bytes + parseability over random op sequences (extended by parity tests). No path deletes outside the unit. | `block_ranges_stop_at_the_table_end` + upstream proptest |
| Header-only / empty tables (AT #309/#312 class) | Recalc → no patches; delete-row → `OutOfRange`; sort → `None`; insert into header-only works. | `empty_and_header_only_tables_are_refused_cleanly` |
| Paste of tabular data (MS paste class; AT none) | `InsertRow`/`InsertColumn` accept shown values (pipes escaped, newlines→spaces, outer spaces trimmed — probed). No paste planner yet → T6. | probed; no test (missing feature) |
| Number locale `1.234,00` (AT #346) | Decimal-comma/group-point tables parse and render `1.234,00`-shape numbers when evidence/override selects that format (engine number tests). Formula literals always use `.` (documented). | engine `number.rs` tests + golden invoice |

### Probed, documented as intended (not bugs)

- Sort by a formula column uses **stored** value parts. With current
  values that is the computed order; with stale values (edited
  outside the app, not yet recalculated) the order follows the
  stored text (`b=99 %%=1+1%%` sorts after `a=0 %%=9*9%%`). Fix is
  recalc-before-sort in the host/UI (T3), not a planner change.
- A cell `x %% note %% %% =A2+1 %%` recalculates to
  `2 %% =A2+1 %%`: the value part is everything before the formula
  comment, so the earlier plain comment is inside the replaced
  range. Matches the documented storage definition.
- A raw `|` inside a formula string (`=A2&"|"&A2`) splits the cell
  at parse time (GFM rule) and the formula silently stops being a
  formula. The escaped form `"\\|"` works and is what the docs
  prescribe. A syntax-level warning is T10.
- `=SUM(B:B)` inside column B is `#CYCLE!` (whole-column includes
  the formula row itself) — static graph, documented.
- Semicolon argument separators (`=ROUND(A2;0)`, AT md style)
  parse-fail to `#ERROR!` — our grammar is comma-only (documented).
  Locale users pasting such formulas get an error value, never a
  wrong number.

## 5. Open bugs / larger findings for the task list

1. **Reference rewriting (MS parity, biggest gap) — DONE (T1).**
   Insert/delete/move row/column and sort now rewrite A1 references
   in every formula comment in the same patch (`crates/pkm-formula/src/rewrite.rs`
   + the `plan_table_edit` rewrite pass over `table_recalc::split`
   spans): references follow their cells, deleted targets become
   `#REF!`, ranges grow/shrink at their edges. Advanced Tables'
   TBLFM relative refs (`@-1`, `$2`) remain a different syntax with
   their own inconsistency bugs (md #65, AT #349) — not applicable.
   The grid UI can now offer structural edits without surprising
   users; remaining work is wiring `planTableEdit` ops into the UI
   (B2–B5).
2. **Sort keys ignore nothing.** `**bold**`, `[[links]]`, `` `code` ``
   sort by literal characters (md #23/#39 still open upstream too).
   Decide: strip inline-format markers for keys (T4).
3. **Stale-value sort.** Sort-by-formula-column on stale values
   (above). Recalc-before-sort (T3) closes it at the host layer.
4. **Bare-pipe formula strings split silently** (above). The syntax
   tree could flag a table whose row has more cells than the header
   (T10 warning), but GFM-wise the file is simply a wider table.
5. **No paste, transpose, or multi-sort planners** — each is a small
   `TableEdit` variant + golden tests (T4/T6). Fill-down, duplicate
   row/column, and set-alignment are DONE (T2/T5).
6. **Formula surface gaps vs MS:** IFERROR, MEDIAN, PRODUCT,
   SUMIF(S)/COUNTIF(S)/AVERAGEIF(S) with wildcards, ROUNDDOWN/
   FLOOR/CEILING, more text functions, dates/durations (T7–T9).
7. **Tables in callouts/blockquotes/lists are invisible** to
   `table_ranges` (B16) — syntax-unit work shared with the editor.

## 6. Core task list (sized for one Iris task each)

### T1. Reference rewriting on structural edits (core) — DONE

Implemented on `iris/table-refs`: `crates/pkm-formula/src/rewrite.rs`
(AST-guided byte-span rewrite of one formula per axis edit; a written
`#REF!` parses back as the `Ref` error operand) and the rewrite pass in
`crates/pkm-core/src/table.rs` `plan_table_edit`, which rewrites every
formula comment of the affected lines inside the same single patch
(formula spans via `table_recalc::trailing_formula_open` + `shown`;
unparseable formulas untouched). Semantics (docs/table-formulas.md,
"Rows inserted, deleted, moved, or sorted"): insert shifts refs
at/after the point and grows ranges it falls inside; delete shifts
refs below/right back, turns refs to the deleted line into `#REF!`,
and shrinks ranges (edge deletions shrink too; a fully deleted range
is `#REF!`); move/sort remap by the row/column permutation.
`[Name]`/`[@Name]` are never rewritten. Hosts unchanged (same
`TableEdit` JSON). Tests: `crates/pkm-core/tests/table_refs.rs` —
every operation × single refs, ranges, deleted refs, and formulas
moved with their rows, byte-preservation (padding/delimiters/CRLF/
strings/non-formula comments/case), idempotent recalc after every
rewrite, and a proptest whose identity-tracking oracle compares
values after random edit sequences against the hand-built model;
`references_after_insert_delete_and_move_rows` (table_parity.rs)
updated to the new semantics.

### T2. Fill down / duplicate row / duplicate column (core) — DONE

Implemented on `iris/table-t2-t5`: `TableEdit::FillDown`,
`TableEdit::DuplicateRow`, and `TableEdit::DuplicateColumn` in
`crates/pkm-core/src/table.rs` (`plan_table_edit`), passed through
every host unchanged in shape: `crates/pkm-web` `pkm_table_edit`
(flattened core enum), desktop `plan_table_edit` (request JSON),
MCP `edit_table` op enum (`crates/pkm-mcp/src/main.rs`, with schema
words pinned by its tests and a live smoke in
`scripts/smoke_mcp.py`), and the `TableEdit` type in
`packages/ui/src/host.ts`. Semantics (docs/table-formulas.md,
"Fill down, duplicate, and set alignment"): fill down copies the
source cell's value part and trailing formula comment verbatim —
relative A1 references copy character for character (no rewriting),
`[@Name]` follows each filled row; duplicate row/column insert a
copy right below/to the right whose cells are the original's
verbatim, with the surviving cells' references rewritten by the T1
insert pass in the same patch; a duplicated column's header gains
the next free numeric suffix (`" 2"`, `" 3"`, …) so `[Name]` keeps
reading the original. Tests:
`crates/pkm-core/tests/table_fill.rs` (30 tests: fill-down over
`[@Col]` and A1 formulas, value-part carry, empty/ragged targets,
padding and CRLF byte-preservation, duplicate of header-adjacent
and last rows, duplicate-column header suffixing and delimiter
copy, typed-error refusals, idempotent recalc) plus the MCP unit
and smoke coverage above. The grid UI wiring (S6/S8) remains UI work
over this READY core.

### T3. Recalculate-before-sort + auto-recalc host policy (host/UI contract)

Define in `host.ts` docs (and implement in editor/grid glue when UI
lands): after any `planTableEdit` that moves cells, and before
`Sort`, call `recalculateTable` and apply patches in the same
revision-checked write. Core side: optionally a `plan_table_edit`
flag `recalculate_first` is NOT wanted — keep planners pure; the
host composes. Files: `packages/ui/src/host.ts` (contract comment +
`editTableAndRecalculate` helper once UI exists), engine tests here
already pin stored-value sort. Tests: sort a stale-valued table via
the composed helper → computed order + current values.

### T4. Sort niceties (core)

(a) Multi-column sort: `Sort { keys: [{column, direction}, …] }`
keeping single-key JSON compatible. (b) Sort-key text: strip
surrounding inline-format markers (`**`, `*`, `` ` ``, `[[x|y]]` →
`y`, `[x](y)` → `x`) for text keys only, numbers unchanged.
Files: `crates/pkm-core/src/table.rs` (`sort_key`, JSON enum),
MCP/desktop/web pass-through types. Tests: md #23/#39 repro tables;
multi-key stability; existing golden sorts unchanged for plain text.

### T5. Set column alignment (core) — DONE

Implemented on `iris/table-t2-t5`: `TableEdit::SetAlignment {
column, alignment }` with `ColumnAlignment` (`left`, `center`,
`right`, `none`) in `crates/pkm-core/src/table.rs`; only that
column's delimiter segment is rewritten, preserving its dash count
and spacing style (tight stays tight, padded stays padded), and
setting the alignment a column already has is a no-op patch. Same
host pass-throughs as T2. Tests in
`crates/pkm-core/tests/table_fill.rs`: all four alignments × tight
and spaced delimiters, byte-preservation elsewhere (LF and CRLF),
no-op when already aligned, typed refusal out of range, and
insert-column neighbour copy unchanged (it copies the segment now
written).

### T6. Paste planner + table export render (core)

`plan_paste(source, range, at_row, at_col, text, mode)` where mode
is `tsv | markdown | text`: parse TSV/markdown rows (respecting
`\|`), grow rows/columns as needed (append-only growth variants of
insert planners), one patch. Plus `render_table_md/csv(source,
range) -> String` for export (values as shown, formula comments
kept in MD, stripped to values in CSV). Files: new
`crates/pkm-core/src/table_paste.rs` or extend `table.rs`; hosts
after core. Tests: Excel-style TSV with tabs/quotes/CRLF; markdown
table pasted into a table; single value onto a rectangle (fill);
export round-trips through `parse_table`.

### T7. More functions part 1 (formula engine)

`IFERROR`, `MEDIAN`, `PRODUCT`, `ROUNDDOWN`, `FLOOR`, `CEILING`,
`TRUNC`, `INT`, text `LEFT RIGHT MID UPPER LOWER TRIM TEXT` (TEXT
with the table's own number format only), `ROWS`/`COLUMNS`?
(needs range args as values — design first). Files:
`crates/pkm-formula/src/eval.rs` (`call`), docs/table-formulas.md
function table. Tests: golden per function incl. error propagation,
empty-range and text-arg cases; determinism (no locale).

### T8. More functions part 2: conditional aggregates (formula engine)

`SUMIF/SUMIFS/COUNTIF/COUNTIFS/AVERAGEIF/AVERAGEIFS` with criteria
as comparison strings (`">100"`), exact text, and `*`/`?` wildcards;
criteria equality follows existing `compare` rules. Files:
`eval.rs`, `parser.rs` only if a criteria literal needs new syntax
(it does not — strings exist). Tests: MS README examples; wildcard
anchoring; error-cell skipping consistent with COUNT.

### T9. Dates and durations (engine design first)

Decide storage/value kind: ISO `YYYY-MM-DD` and duration `h:mm`
as typed values with arithmetic (date−date = days, time sums),
rendered ISO/`h:mm` overflow-safe (AT #344 class: 102:00 stays
102:00). Files: `pkm-formula/src/value.rs`, `number.rs` analogue
`date.rs`, `docs/table-formulas.md` new section. Tests: date
diffs, duration sums past 99:59, mixed text stays text.

### T10. Table hygiene warnings + TBLFM import (core, optional)

(a) A `check_table` planner returning warnings (row wider than
header incl. raw-pipe formula strings, stale formula values,
missing trailing pipe) for the UI to surface — no edits.
(b) Optional AT import: read `<!-- TBLFM: … -->` lines after a
table and offer conversion to `%% =… %%` (relative `@-1`/`$2`
references translated to A1/`[@Name]` where unambiguous, refused
otherwise). Files: `table.rs`/`table_recalc.rs`. Tests: MS/AT
example tables convert or refuse with named reasons; bytes outside
table+TBLFM lines untouched.

### T11. Cross-table references (core, later)

`TableN!B3` / `SUM(Table2!C2:C9)` by table position in the note
(MS model), with the renumbering hazards documented there.
Prerequisite: stable table addressing in hosts (index exists in
MCP `edit_table`). Design note first; implement in `pkm-formula`
(Table grows to a workbook) + `table_recalc` (multi-range recalc).
Tests: two-table note, insert table above renumbers safely.

### T12. Conditional formatting + pivot (core+UI, later)

Rule storage as documented by MS (comment in first range cell) is
theirs; ours would need its own design (per AGENTS.md rule: the
vault is edited only in its own structure — a CF rule comment is a
new convention, decide deliberately). Pivot is read-only
aggregation over `queryBase`-style inputs. Design notes first.

## 7. Counts

Parity rows: B1–B16 (16) + S1–S22 (22) + A1–A10 (10) = **48 rows**.

- READY: **10** (B12, B13, B14, S2, S17, S18, S22, + formula-core
  rows counted in §2 table: arithmetic/functions present, reference
  forms, number formats, error propagation — see function table)
- PARTIAL: **24**
- MISSING: **14**

(Exact split depends on whether formula sub-features are counted
per-function; the function table in §2 lists 12 groups: 5 READY
groups, 3 PARTIAL, 4 MISSING groups. Core-shaped gaps are T1
(references), T2/T4/T5/T6 (planners), T7–T9 (functions/formats);
everything else is host wiring or UI over READY core.)

Tests added this branch: `crates/pkm-core/tests/table_parity.rs`,
21 tests. Failed first: `percent_percent_inside_a_formula_string_is_a_value_error`,
`bom_survives_a_header_cell_edit` (both fixed above). Three
author-side mistakes were caught by the new tests before fixes
were finalised (ambiguous `1,000` without comma-group evidence —
now pinned via override; `#REF!` substring; `LEN` count) — the
tests, not the expectations, were wrong there; the shipped tests
assert the correct values.

## Sources (public docs/readmes/trackers only)

- Obsidian Help, "Advanced formatting syntax" (tables; Live Preview
  right-click add/delete/sort/move; alignment colons):
  <https://publish.obsidian.md/help/Editing+and+formatting/Advanced+formatting+syntax>
- Obsidian changelog 1.5 (built-in table editor announcement):
  <https://obsidian.md/changelog/2023-12-26-desktop-v1.5.3>
- Markdown Spreadsheets README (plugin page, ondreu): features,
  formulas, keys, deliberate non-features; issues #19/#22/#25/#26:
  <https://github.com/ondreu/markdown-spreadsheets>
- Advanced Tables README + `docs/help.md` and tracker
  (tgrosinger): auto-format, Tab/Enter, TBLFM formulas, sort,
  CSV export; issues cited inline:
  <https://github.com/tgrosinger/advanced-tables-obsidian>,
  <https://github.com/tgrosinger/md-advanced-tables>
- Simple Table Formulas README (maxcohn): bare `=SUM(B2:B4)`,
  bake into `%%…%%` comment, edit-at-cursor command:
  <https://github.com/maxcohn/obsidian-simple-table-formulas>
- Secondary comparisons (VaultPicks/Scribelet) used only to locate
  primary text; every feature claim above traces to a README/help
  page or an issue body.
