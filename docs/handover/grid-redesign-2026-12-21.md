# Grid redesign handover

Branch: `codex/grid-redesign`. Fork point: `b01bceb0`. The user authorized pushing this branch. Pull request creation and deployment are separate approval steps.

## Current behavior

- Grid opens a note workbook with tabs for its Markdown tables and CSV blocks. The cell bar edits the selected cell. CSV workbook formulas can reference other sheets. Existing standalone and embedded CSV/TSV formula support remains available.
- Each stored column owns its sort and filter menu. Sorting and filtering act on the displayed rows until the user explicitly keeps the sort order.
- The flat grid fills the viewport with rows and columns at their current sizes. It grows when scrolling near the right or bottom edge up to 128 columns and 2,000 rows. Layout and scrolling leave the note bytes intact. Sorted and filtered views show the stored column range.
- The wider toolbar exposes Clipboard formats and Cells menus and direct Freeze first column, Range and Import actions. The widest layout also exposes direct Edit and Conditional formatting actions. Narrow panes expose those commands through More.
- The clipboard supports TSV, Markdown tables and HTML tables. Pasted ranges write as one undoable edit. XLSX import and export use a lazy codec and preserve supported rich text and workbook formulas.
- Workbook writes resolve the selected sheet from the latest note before planning. An unchanged sheet can move. A changed, removed or indistinguishable sheet blocks the write and retains the cell draft. XLSX dates import as `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm:ss[.SSS]` using the workbook date and time.

## Implementation map

- `packages/ui/src/grid.ts` owns the bounded viewport and scroll-growth arithmetic. `packages/ui/src/markdown-grid.tsx` measures the scroll area and trailing row, reacts to panel changes and renders the toolbar commands. `packages/ui/src/workspace.css` selects the toolbar layout by container width. `packages/ui/src/workbook-view.tsx` supplies the file-picker action and owns workbook save and history.
- `packages/ui/src/grid-clipboard.ts` handles clipboard conversions. `packages/ui/src/grid-workbook.ts` and `packages/ui/src/grid-excel.ts` handle workbook structure and XLSX. Cross-sheet evaluation uses `crates/pkm-formula`, `crates/pkm-core/src/sheet.rs`, the Sheets WASM bridge and the desktop host.
- `packages/ui/tests/grid-suggest-1220.test.ts` covers viewport sizing and the caps. `scripts/web_tables_grid_probe.mjs` covers the workbook browser journey, including live panel resize, the promoted actions, vertical resize and growth on both scroll axes. `docs/design/grid-parity.md` and `docs/design/COVERAGE.md` record the behavior and evidence.

## Verification

- The viewport regression reproduces on the previous build: collapsing both side panels increases the viewport width without adding any columns.
- The fixed web build passed the browser probe in all eight combinations of Chromium and Firefox, desktop and phone, and light and dark. It checks that resizing and scrolling preserve the exact synthetic note bytes. The web production build and both TypeScript project checks passed.
- The final unit run passed all 914 tests with two test workers. An earlier run overlapped a build and hit the 20,000-line merge-diff timing assertion. The measured code is unchanged.
- The original workbook pass recorded 434 Rust test passes, four ignored tests, and a passing Sheets ABI check. The viewport and toolbar follow-up changes TypeScript and CSS.
- The PR follow-up adds regression coverage for external sheet insertion and replacement while a draft is open, including byte-exact note preservation on a blocked write. The browser workbook probe covers XLSX dates, timestamps and fractional seconds.
- Screenshots and logs live in the Cloud workspace under `test-results/grid-viewport-review/`. On an ordinary build host, reproduce with `scripts/run_heavy.sh --exclusive --wait -- node scripts/web_tables_grid_probe.mjs --browser=chromium` and the same command with `--browser=firefox`. Point `FROSTFLAKE_TEST_DIST` at the production web build and `FROSTFLAKE_GRID_EVIDENCE` at the evidence directory. The probes create synthetic OPFS vaults.

## Remaining checks

- Remote `main` was observed at `54e6e397`. Check the integration against current `main` before the merge gate, then run all six required checks on the final candidate and obtain the Reviewer GO for the workbook write and file-format paths.
- Native desktop runtime and physical phone checks remain open. The browser phone checks use a synthetic vault and a phone viewport.
- The repository workflow triggers on pushes and pull requests targeting `main`. Publishing this work branch alone does not run that workflow. Leave PR creation with the user-approved handoff.
- Keep generated `apps/web/public/*.wasm` out of commits.
