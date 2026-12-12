# Function audit for the UI build (December 11, 2026)

Goal: every function the UI will need exists in the core and on every host
(desktop Tauri, web WASM/NoteHost including server-mode sessions, MCP where
it makes sense) before the UI work starts, so the UI chunk only builds UI.

Sources: `docs/ui-review-2026-12-10.md` (chunks A–I), `docs/ui-spec.md`,
`docs/design/PATTERNS.md`, `docs/design/COMPONENTS.md`, README status table.
Method: grepped the code at `origin/main` `fe5c2bc4` — `crates/*`,
`apps/desktop/src-tauri` (`lib.rs`, `vaults.rs`, `sync_setup.rs`,
`attachments.rs`), `apps/desktop/src/tauri-host.ts`,
`apps/web/src/core.ts`, `crates/pkm-web/src/lib.rs`,
`apps/web/src/browser-host.ts`, `apps/web/src/server-main.tsx` (session
host), `packages/ui/src/host.ts` (the `NoteHost` contract), `crates/pkm-mcp`.

Status key:

- **READY** — core function exists and every host the UI needs exposes it.
- **PARTIAL** — core exists but a host binding is missing, or a host exists
  but the core function is incomplete. The gap column names the missing part.
- **MISSING** — no core function (and no usable host binding).
- **UI-ONLY** — pure client/device state; no core function needed. Codex can
  build it without core work. Where the mechanism exists but a Codex
  decision is still needed (for example which storage key), the gap says so.

Host shorthands: **D** = desktop Tauri (`tauri-host.ts` + commands),
**W** = web browser host + WASM (`browser-host.ts` / `core.ts` /
`pkm-web`), **S** = web server-mode session host (reuses `browserHost` with
a session store and overridden `search`/`writeConfig`), **M** = MCP
(`crates/pkm-mcp`). "All hosts" below means D+W+S (+M where noted).

## A. Shell and panels

| Function | Status | Where it lives (file:function) | Gap |
| --- | --- | --- | --- |
| Open tabs: list, activate, close, reorder | UI-ONLY | `packages/ui/src/shell.tsx` (`Frame`/`docHead` slot only; no tab store in code yet) | No tab model exists in shared UI. Codex owns it; state is per-device (PATTERNS "Persist workspace"). No core work. |
| Tabs restore across restart (per device, per vault) | UI-ONLY | — (same as above) | Needs a device-local store (localStorage / app config). No core function needed; Codex picks the key/shape. Must not overwrite explicit choices on temporary narrow-window collapse. |
| Second editor (open note beside) from Ctrl+click / graph node | UI-ONLY | — (no second-editor state found) | Pure UI state in shell/context panel. No core function needed. Desktop-only per review; phone opens full-screen (already the behaviour). |
| Sidebar width resize + persist per device | UI-ONLY | `packages/ui/src/shell.tsx` (`Frame.drag`/`nudge`, `LAYOUT_KEY="pkm-layout"`, `stored()`/`localStorage`) | Mechanism exists (single global layout object on this device). Per-vault scoping and the PATTERNS rail rules (64px left rail, click empty rail area to expand) are Codex UI work. No core gap. |
| Context panel width resize + persist per device | UI-ONLY | `packages/ui/src/shell.tsx` (same `Layout {side, ctx, rail, context}`, `LIMITS.ctx`) | Same as sidebar. AI dock height resize is not in `Layout` yet — Codex adds it; device-local only. |
| Panel collapse/expand, reduced-motion animations | UI-ONLY | `packages/ui/src/shell.tsx` (`rail`/`context` flags); CSS motion tokens in `packages/ui/src/tokens.css` (`prefers-reduced-motion` disables) | Codex UI work only. |
| Custom title bar (draggable strip, window controls) | PARTIAL | — (`apps/desktop/src-tauri/tauri.conf.json` still uses the OS title bar; no title-bar component found) | Desktop host gap only: Tauri `decorations:false` + drag region + window-control commands, or keep OS chrome and document the deviation. No core gap. Web must not imitate window controls (PATTERNS). |
| Vault switcher list (known vaults dropdown) | READY | Core/hosts: desktop `Registry::list` (`apps/desktop/src-tauri/src/vaults.rs`) + `known_vaults` command (`lib.rs`), web `VaultList::list` (`apps/web/src/vaults.ts`), shared type `KnownVault` (`packages/ui/src/welcome.tsx`). Switch: `open_vault`/`switch_to` (`lib.rs`), web `?vault=<id>` reload (`apps/web/src/vault-host.ts:webVaultHost.openFolder`) | None for the list. The dropdown itself is Codex UI. MCP has no vault-list tool — correct: one server serves one vault. |
| "Open another vault…" (open external folder) | READY | Desktop: `pick_folder` + `open_vault` (`lib.rs`, external kind read-only); web: no folder picker by design (`vault-host.ts` ignores folder; `pickFolder` absent) | Web cannot open a local folder (browser sandbox) — by design; web shows only browser vaults. No core gap. |
| Settings → Appearance: theme (light/dark/system) + scheme/accent/canvas persistence | UI-ONLY | `packages/ui/src/settings.tsx` (`Settings.mode/theme/accent/canvas`, `localStorage` key `pkm-settings`, `update()` writes through), `packages/ui/src/theme.ts:themeVariables` | Already device-local. Moving the toggle out of the shell into Settings is Codex UI. No core gap. |
| Settings → Appearance: density (Comfortable/Compact) persistence | PARTIAL | CSS exists: `packages/ui/src/tokens.css` (`:root[data-density="compact"]`); theme modules note density is independent | No `density` field in `Settings` (`settings.tsx`) and nothing sets `data-density`. Small UI/host task: add the field + apply it; tokens already respond. No core gap. |
| Command palette (Ctrl/⌘K: go to file, run command, create) | READY | Core/hosts: `listPaths` (pkm-vault-fs `Vault::list_paths`, D/W), commands are UI-side; UI: `QuickSwitcher`/`matchCommands` (`packages/ui/src/switcher.tsx`), Ctrl+K in `packages/ui/src/editor.tsx` | None. Codex wires the shell entry point. |
| Deep search tab entry (separate from palette) | UI-ONLY | — | Entry point is UI. The search function itself has gaps — see chunk A search row and "Search with filters" below. |

## B. Welcome, vault setup and creating notes

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| Create a Frostflake vault (default, no choices) | READY | Core: `pkm_vault_fs::seed_plan(today)` + `Vault::seed`/`seed_with` (`crates/pkm-vault-fs/src/seed.rs`), WASM `pkm_seed_plan` (`crates/pkm-web`, `core.seedPlan` in `apps/web/src/core.ts`); desktop `create_vault` (`lib.rs`) seeds after `prepare_new` + profile save; web `webVaultHost.createVault` (`vault-host.ts`, core passed from `main.tsx`) writes the plan through the store after an empty check | None core-side. Seeding writes only on vault creation; an external vault opened from disk is never seeded. |
| Default layout: object-based, one folder deep, rich frontmatter | READY | Core: `pkm_objects::default_types` / `default_types_json` (`crates/pkm-objects`, seven types, one folder deep) seeded as `.frostflake/types.json` by `seed_plan`; each type's base from `plan_type_base`, plus `Inbox.base`/`Tasks.base`, `.frostflake/tasks.json`, `Templates/Daily.md` and `Daily/YYYY-MM-DD.md` conventions | None. |
| Ready-made object types with templates (Note, Person, Project, Meeting, Book, Idea, Task…) | READY | Core: `pkm_objects::default_template` (`crates/pkm-objects`, Note/Person/Project/Meeting/Book/Idea/Task texts next to `plan_object`/`plan_type_base`), seeded as `Templates/<type>.md`; `Vault::create_object` falls back to the shipped text when the template file is missing (`objects.rs`); object creation READY (`pkm_create_object`, MCP `create_object`) | None. |
| Custom object type built by picking fields → template made from them | READY | Core: `pkm_objects::template_from_fields(type_name, properties)` (`crates/pkm-objects`) generates a template whose frontmatter declares exactly those keys; type definition + save READY (`save_object_types`, D/W hosts, MCP `list_object_types`) | None core-side. Wiring the Settings form to call it is UI (Codex). |
| Starter notes for a new vault (links, tags, objects, daily, tasks, tables examples) | READY | Core: `seed_plan` starter notes (`crates/pkm-objects/src/seed.rs`, written by `crates/pkm-vault-fs/src/seed.rs`): Start here (links/tags), a Person object, a Project with a formula table, a Task note, an inbox capture, and today's daily note with a `#task` task; written by desktop `create_vault` and web vault creation; verified in `seed.rs` tests (parse, links resolve, bases evaluate, formula recalculates) and the desktop/web harnesses | None. |
| Open existing folder as external vault (read-only) | READY | Desktop: `open_vault` with `VaultKind::External`, `writable:false` (`vaults.rs`, `lib.rs open_vault`); `detect_conventions` (READ below). Web: n/a by design | None desktop-side. |
| External vault "Allow editing" confirmation persisted per vault | READY | `Registry::set_writable` (`vaults.rs:124`) persisted in `vaults.json`; desktop command `set_vault_writable` (`lib.rs:886`) re-opens the vault with the new permission; `require_writable` gates writes | None. (Review's Iris check is done: flag persists per vault and desktop honours it.) MCP has no equivalent — correct, MCP gets `--allow-write`/scopes instead. |
| Convention detection offered in one setup step (Daily/Tasks/objects) | READY | Core: `pkm_core::conventions::detect_from_files` (`crates/pkm-core/src/conventions.rs:734`), `Vault::detect_conventions` (`crates/pkm-vault-fs/src/conventions.rs:31`); hosts: `detectConventions` in `host.ts`, D command `detect_conventions`, W `pkm_detect_conventions`/`core.detectConventions`, MCP `detect_conventions` (read-only) | None. The one-step offer UI is Codex. |
| Join a synced vault (welcome choice 3) | PARTIAL | Sync setup host exists: `SyncSetupHost` (`packages/ui/src/sync-setup.tsx`) — server claim/join (`serverAddDevice`/`serverPairing`), mesh add-device; desktop impl in `apps/desktop/src-tauri/src/sync_setup.rs`, web worker impl in `apps/web/src/setup-host.ts` (mesh pairing returns null/unsupported on web) | Welcome screen has create/open but no "join synced vault" entry wired to the setup host. Core/host pairing is READY; the welcome entry is Codex UI. Web mesh-join unsupported is a known platform limit, not a core gap. |
| Visible "New object" button with type arrow (sidebar) | READY | Core/hosts: `createObject` (D/W/M, see Objects); UI component exists: `NewObjectButton` (`packages/ui/src/new-object.tsx`), `useObjectTypes` (`objects-view.tsx`) | None core-side. If missing in the current build, it is a shell-wiring fix (Codex), not core. Vaults without types fall back to plain note creation (next row). |
| Create a plain note (no object types) | READY | Core: `Vault::create_note` (`typed.rs`, plans via `Vault::plan_note`, writes through the batch create path, second create `exists`); hosts: `createNote` (`host.ts`), D `create_note` command, W `browserHost.createNote` via WASM `pkm_new_note` + null-expected store write; MCP `create_note` bytes identical | The UI "New note" control comes in the user's UI pass (WEB-01 fixed in core). |
| New note from a template the user picks (non-object vaults) | READY | Core: `Vault::plan_note_from_template` (shared `pkm_daily::render_template`, planned in the core) + `Vault::create_note(template_path)`; hosts: `createNote({templatePath})`, D `create_note`, W `pkm_plan_note`/`core.planNote` + store write | None core-side; the picker UI is the user's UI pass. |

## C. Editor

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| Read note + revision-checked edit (byte patches) | READY | Core: `Vault::read_note`/`edit_note` (`crates/pkm-vault-fs/src/lib.rs`), `pkm_apply_patches`; hosts: `readNote`/`editNote` (D/W/S), MCP `read_note`/`edit_note` | None. This is the write path every other editor function uses. |
| Editor transactions (UTF-16 steps → byte patches, atomic) | READY | Core: `pkm_core::transaction::plan_transaction` (`crates/pkm-core/src/transaction.rs`); hosts: `planTransaction` (D `plan_transaction`, W `pkm_plan_transaction`); MCP `edit_note` (transaction form) | None. |
| Edit units / blocks of a note | READY | Core: `pkm_core::blocks::blocks_json` (`crates/pkm-core/src/blocks.rs`); hosts: `blocks` (D `note_blocks`, W `pkm_blocks`) | None. |
| Syntax tree export (range-scoped, lossless) | READY | Core: `pkm_syntax` (`Parsed::to_json`, range export in `pkm-web::syntax_range`); hosts: `syntax` (D `syntax_tree`, W `pkm_syntax_range`, worker off UI thread) | None. |
| Click anywhere and type; empty note = one caret paragraph; click below last block → caret at end | UI-ONLY | — (rich editor behaviour, `packages/ui/src/rich-editor.tsx`) | No core gap: the transaction layer accepts an insertion at the document end. Codex editor work. |
| Formatting toolbar actions (heading/bold/italic/…/table/image/embed) | UI-ONLY | Toolbar is UI (`rich-editor.tsx`); every action reduces to `planTransaction` + `editNote` | No core gap. "Insert table/image/embed" items only need the byte-patch path above (READY) plus attachment insertion (see Attachments chunk). |
| Block handle: drag-reorder, turn into another kind, duplicate, delete | READY (core) / UI pending | Core: `pkm_core::blocks_edit::plan_block_move` / `plan_block_transform` / `plan_block_duplicate` / `plan_block_delete` (units by byte range + content hash; stale ids refused with typed errors; each emits `Step[]` for `planTransaction`, so hosts need no new commands) in `crates/pkm-core/src/blocks_edit.rs`; hosts: `planBlock` (D `plan_block` command in `apps/desktop/src-tauri/src/lib.rs` + `tauri-host.ts`, W `pkm_plan_block` via `Core.planBlock`/`browserHost`), types in `packages/ui/src/host.ts` (`BlockId`, `BlockKindTarget`, `BlockPlan`) | None core-side. The drag handle/menu UI is Codex (tomorrow's UI pass): it names blocks by `{start, end, hash}` from `blocks` and writes the planned steps through `planTransaction` + `editNote`. Inline content (marks, links, comments) survives transforms; nested list children move with their parent; exactly one blank line at each seam; frontmatter never moves; CRLF stays CRLF. |
| Markdown-as-you-type (### → heading, - , 1. , > , - [ ], fence) | READY | Core: windowed reparse (`pkm_syntax::reparse`) feeding units; editor applies the transaction; bytes stay as typed | None core-side. Codex editor slice. |
| Slash menu (`/`) inserting blocks incl. table, Mermaid, code+language, task, canvas embed | READY (core) / UI done | Core: `planTransaction` one patch at caret; UI exists: `SLASH_ITEMS`/`insertFor` (`packages/ui/src/slash-menu.ts`), `SlashMenuView`, wired in `rich-editor.tsx` | None. Canvas embed needs a create-canvas call first (see Canvas row: create file is via batch/store write — READY as generic file write, no dedicated host method). |
| @ menu (today/daily, date picker, matching notes, "New object…") | PARTIAL | Core pieces READY: `dailyNote` (creates daily), `createObject`, `search`/`listPaths` for matching notes, `resolveLink` | No "@" trigger/menu in the editor (grep found none). All inserts are one patch via `planTransaction` once Codex builds the menu. No new core function needed; listed PARTIAL only because the feature does not exist yet and Codex must compose daily+object creation before inserting the link. |
| Source mode (rich look, syntax shown, same background) | UI-ONLY | — (no source-mode component found) | Pure view switch: show `snapshot.source` in a code view; edits go through `editNote` with a whole-text patch or `planTransaction` on the frontmatter/… units. No core gap. Canvas correctly has no source option (Canvas view is a different file kind). |
| Line width: readable/full per vault + quick toggle | PARTIAL | Numeric slider exists per device: `Settings.lineWidth` (px, `settings.tsx`), applied as `--line-width` (`theme.ts:themeVariables`); tokens define `--readable-width: 72ch` | Per-vault readable/full choice does not exist: the setting is device-local px (560–960), not a vault setting, and there is no readable/full enum or secondary-toolbar toggle. Vault-scoped choice needs a `.frostflake/` config via `writeConfig` (READY generic mechanism) + host read (T9). |
| Properties card: read + edit frontmatter as patches | READY | Core: `pkm_retrieval::metadata::properties_json` / `frontmatter_edit_json_with_types` (`crates/pkm-retrieval/src/metadata.rs`); hosts: `properties`/`planPropertyEdit` (D `note_properties`/`plan_property_edit`, W `pkm_properties`/`pkm_frontmatter_edit`); MCP `set_frontmatter` via batch | None. Kind-mismatch errors already name the property (README). |
| Undo/redo of editor transactions | PARTIAL | In-session editor history (`packages/ui/src/history.ts` `UndoStack` wired in `rich-editor.tsx`, slice 5: inverse patch lists, one atomic `editNote`, refused over an outside change); `planTransaction` is pure (no redo stack). Undo across restarts is not offered; T17 version history (READY, no UI) is the cross-version path | In-session undo works; across restarts/synced versions use Version history (below), not this stack. |
| Link resolution (wikilink → path/heading/block) | READY | Core: `pkm_retrieval::links::resolve_wikilink`; hosts: `resolveLink` (D, W); MCP `resolve_citation` is adjacent (citation → passage) | None. |

## D. Markdown rendering

Rendering happens in shared UI over core units/syntax; the core-side needs
are units, syntax, and per-feature data. Bugs listed in the review (#12, #14,
#10, …) are UI/render fixes unless the data is missing.

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| Ordered-list numbering (1. 2. 3.) | UI-ONLY | Units carry list structure (`pkm_core::blocks`, `pkm_syntax`); renderer in `packages/ui/src/preview-parts.tsx` | Review bug #12. Renderer fix; no core gap expected (verify list `start` reaches units — if not, small syntax addition). |
| Web links open in system browser | READY | `openUrl` in `host.ts`; D `open_url` command (scheme-checked, `lib.rs:2087`); W new-tab (`browser-host.ts`); renderer calls it (`preview-parts.tsx` `webHref`/`safeHref` in `units.ts`) | None. |
| Embedded Markdown notes `![[Note]]`, heading/block embeds | READY | UI `NoteEmbed`/`embeddedUnits` (`preview-parts.tsx`), depth-capped; data via `readNote` + `blocks`/`syntax` + `resolveLink` | None core-side. |
| Images respect line width + Obsidian resize syntax `![[img\|300]]`, `![alt\|300](img.png)` | READY | UI `imageSizeFromAlt` (`preview-parts.tsx:34`), `AttachmentImage` width/height (`attachments.tsx`); host `attachmentUrl`/`convertImage` | None core-side. |
| Footnotes | READY | UI `FootnoteRef`/`FootnoteDef` (`preview-parts.tsx`), syntax units | None. |
| LaTeX inline/display (KaTeX, every app) | READY | UI `packages/ui/src/math.tsx` (bundled KaTeX, `renderMath`); no core function needed (source bytes pass through) | None. |
| Syntax highlighting in code blocks (theme-aware) | READY | UI `packages/ui/src/highlight.ts` (`highlightTokens`, lowlight) | None core-side. |
| HTML blocks as sanitized HTML | READY | UI `sanitizeHtmlBlock` (`packages/ui/src/sanitized-html.ts`), used by `preview-parts.tsx` | None. |
| `artefact` HTML fence → sandboxed frame | READY | UI `ArtefactFrame`/`artefactDocument` (`packages/ui/src/artefact-view.tsx`); note: review spells it `artifact`, code accepts `artifact` info string | None. (README: scripts blocked, inline styles allowed.) |
| Base embeds `![[x.base]]`, ` ```base ` fence | READY | File embeds: `BaseEmbed` (`preview-parts.tsx:207`) via `queryBase`. Fence form (updated December 12): `fenceKind` (`fence-info.ts`) maps `base` and `BlockBody` in `preview-parts.tsx` renders the named `.base` via `BaseEmbed` | None. |
| Mermaid renders inline, no background box, respects line width | READY | UI `MermaidDiagram` (`packages/ui/src/mermaid-view.tsx`, Pele renderer, sanitized SVG) | None core-side. |
| Mermaid visual edit (Visual/Source switch) | READY (core) / UI missing | Core: `crates/pkm-mermaid` (lossless flowchart + sequence + state + class model, byte-patch edits), vault `edit_mermaid`, MCP `read_mermaid`/`edit_mermaid`, desktop `mermaid_model`/`plan_mermaid_edit`, web `mermaidModel`/`planMermaidEdit` (lazy `pkm_mermaid.wasm`, cap 120 KB) | Visual editor UI (user's UI pass). Other diagram kinds (ER/gantt/pie) are opaque round-trip only (docs/mermaid-editor.md). |
| Backlinks with surrounding context + highlight (core returns context) | READY | Core: `Vault::backlinks` (`crates/pkm-vault-fs/src/note_info.rs:75`) returns `BacklinkContext` (`pkm_retrieval::backlink_context::for_link_range`: ~280 chars, UTF-16+byte highlight, block range); graph edges also carry `context` (`GraphData` in `host.ts`); UI `contextLinks` derives rows from `graph(path,1)` (`context-panel.tsx`) | None. Note the host contract has no dedicated `backlinks` method; the UI uses `graph` edges which carry the same context. MCP has no backlinks tool (graph is not exposed on MCP either) — add only if agents need it (T12, optional). |
| Similar notes for a note (context panel "Similar") | PARTIAL | `similarPairs` is READY everywhere (below). Per-note `similar(path, limit)` exists in the contract (`host.ts:553`) but no host implements it (no `similar(` impl in D/W; core has no per-note similar function, only pairs) — rechecked December 12, still PARTIAL | Core gap: derive per-note neighbours from `similar_pairs` (filter pairs containing path, sort by score) — trivial core/host addition (T12). Until then context panel hides the section (`hasSimilar` check). Embedding-based per-note search (`Vault::search` dense) exists but is query-based, not note-based. |
| Square blockquotes / inline-code tint / table vertical lines (styling) | UI-ONLY | CSS in `packages/ui/src/ui.css` + tokens | Codex styling. No core gap. |

## E. Tables and the grid

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| Table cell edit (Markdown table, one patch) | READY | Core: `pkm_core::table::set_cell` (`crates/pkm-core/src/table.rs`); hosts: `planTableCellEdit` (D `plan_table_cell_edit`, W `pkm_table_cell_edit`) | None. (README "Markdown table grid editing — Designed" refers to the full grid UI, not this planner, which exists.) |
| Table formulas: engine + recalculation as patches | READY | Core: `pkm_formula::recalculate` (`crates/pkm-formula`), `pkm_core::table_recalc::recalculate_table` (`crates/pkm-core/src/table_recalc.rs`); hosts: D `plan_table_recalc` + `recalculateTable`, W `pkm_table_recalculate` + `Core.recalculateTable`/`browserHost`, MCP `recalculate_table` | None. |
| Add/delete/move row or column; sort table | READY | Core: `pkm_core::table::plan_table_edit` (`crates/pkm-core/src/table.rs`); hosts: D `plan_table_edit` + `planTableEdit`, W `pkm_table_edit` + `planTableEdit`, MCP `edit_table` | None. |
| Fill down; duplicate row/column; set column alignment | READY | Core: `FillDown`/`DuplicateRow`/`DuplicateColumn`/`SetAlignment` in `plan_table_edit` (`crates/pkm-core/src/table.rs`; fill-down semantics in `docs/table-formulas.md`); hosts: D `plan_table_edit` + `planTableEdit`, W `pkm_table_edit` + `planTableEdit`, MCP `edit_table` ops `fill_down`/`duplicate_row`/`duplicate_column`/`set_alignment` | None core-side. Grid UI wiring (buttons/keys) over READY core is UI work (table-parity T2/T5). |
| CSV sheet grid: read + cell edit | READY | Core: `pkm_core::sheet` (`sheet_json`, `cell_edit_json`); hosts: `sheet`/`planCellEdit` (D `sheet_grid`/`plan_cell_edit`, W `pkm_sheet`/`pkm_cell_edit`); MCP `read_sheet`/`set_cell` | None for read/edit-cell. Structural row/column ops on sheets share the T2 gap if Codex wants them there too. |
| Full-screen grid UI (A/B/C, rows, cell reference, formula bar) | UI-ONLY | Shell: `FullScreen` (`packages/ui/src/fullscreen.tsx`); sheet view: `SheetView` (`sheet.tsx`), `columnName` (`grid.ts`) | Pure UI over READY cell planners. Blocked on T2/T3 for row/column/sort/formula actions. |
| Grid export (CSV, XLSX if cheap, Markdown) | MISSING (CSV/MD trivial, XLSX none) | — (no export found in `sheet.tsx`/`grid.ts`) | CSV export = the sheet source itself (download); Markdown export = serialize the table unit (core could emit it, or UI joins cells — UI-ONLY feasible). XLSX needs a writer (new dependency decision). Core task only if Codex wants canonical serialization (T2 includes MD/CSV render helpers). |
| Formula bar / formula editing UI | PARTIAL | Storage format READY (`docs/table-formulas.md`: `%% =FORMULA %%` comment in cell); recalc READY in core | Editing a formula is a cell edit (READY planner writes cell text incl. the comment). Showing parsed formula/value split in a formula bar is UI over the recalc result (T3 exposes patches + errors). No separate core gap beyond T2/T3. |

## F. Graph

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| Graph data (nodes/edges, wikilinks solid) | READY | Core: `pkm_retrieval::graph::build`/`graph_json` (`crates/pkm-retrieval/src/graph.rs`), `Vault::graph` (`crates/pkm-vault-fs/src/bases.rs:112`); hosts: `graph(center, depth)` (D `note_graph`, W `pkm_graph`); UI derives backlinks from it | None. MCP exposes no graph tool — fine (agents use `search`/`list_notes`); add only on request. |
| Graph filters (center/depth/ghosts/limit) | READY | `GraphOptions {center, depth, ghosts, limit}` (`graph.rs:64`); host contract passes `center, depth` (`host.ts graph()`); WASM `pkm_graph` takes the same request JSON | `ghosts`/`limit` are not in the `NoteHost.graph` signature. If Codex wants filter controls beyond center/depth, widen the signature (host-only change, core already supports it). Tag/folder graph filters do not exist in core — only add if the UI spec requires them (G-tasks). |
| Similar-note pairs with scores (bounded, ≥0.30) | READY | Core: `pkm_retrieval::similar::similar_pairs` (`crates/pkm-retrieval/src/similar.rs`), `Vault::similar_pairs` (`bases.rs:140`); hosts: `similarPairs` (D `note_similar_pairs`, W `pkm_similar_pairs` via `core.similarPairs`), MCP `similar_pairs` | None. Opacity mapping (30–100% → 0–70%) is UI. Note: server-mode session host reuses `browserHost`, so pairs work there too, computed in-page. |
| Graph layout/forces, pan/zoom preserve, click node → second editor | UI-ONLY | UI `layout()` (`packages/ui/src/graph-layout.ts`), `GraphView` (`graph.tsx`) | Codex UI. State persistence is device-local (UI-ONLY). |
| Graph accessibility alternative (list of relationships) | UI-ONLY | — | UI text list over READY graph data. No core gap. |

## G. Bases

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| Evaluate a base (table/list/cards views, formulas/functions, filters/sort/group) | READY | Core: `pkm_retrieval::bases::query_json` (`crates/pkm-retrieval/src/bases.rs`), `Vault::query_base` (`bases.rs:42`); hosts: `queryBase` (D `query_base`, W `pkm_query_base`, S via browserHost), MCP `query_base` | None. Unsupported parts come back in `unsupported[]` for the UI to surface. |
| Automatic base (all notes, one view per type) when no file | READY | `Base::automatic` (`bases.rs:1516`), same `queryBase(null, view)` path | None. |
| Edit a note property from a base cell | READY | Via `planPropertyEdit` + `editNote` (`writeProperty` in `packages/ui/src/bases.tsx`); `columnProperty` maps columns | None. `file.*`/`formula.*` columns are read-only by design. |
| Create/edit a `.base` file (views, filters, columns defined in UI) | PARTIAL | `.base` files are plain files: create/write via batch (`apply_batch` create) / store write; type bases generated by `plan_type_base` (`crates/pkm-objects/src/lib.rs:963`) when an object is created | No core validation/planning function for "save this base definition" (equivalent of `plan_type_base` for arbitrary user definitions) and no MCP/desktop `save_base`. Editing base definitions in UI today means writing YAML text. Add `validate_base`/`plan_base_save` (T11) if Codex builds a base editor; text editing via Source mode works without it. |
| Bases stretch full width regardless of line width | UI-ONLY | CSS/layout in `BaseView` (`bases.tsx`) | Codex styling. PATTERNS allows 0–8px padding by view. |
| Object type's base kept in sync (created with first object; hand-edits preserved) | READY | `plan_type_base` + `Vault::create_object` returns base status `created/unchanged/base_modified/failed` (`host.ts ObjectBase`) on D/W/M | None. |

## H. Tasks

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| List tasks across the vault under the global filter | READY | Core: `pkm_retrieval::metadata::tasks_filtered` + `Vault::list_tasks` (`crates/pkm-vault-fs/src/tasks.rs:75`); hosts: `listTasks` (D `list_tasks`, W per-note `core.listTasks` aggregated in `browserHost.listTasks`); MCP `list_tasks` | None for the query. Review #19 ("list shows nothing") should be retested against the current build; the filter default is `#task` (next row). |
| Global task filter setting (read; `#task` default; empty = every checkbox) | READY | Core: `pkm_core::tasks::task_filter` (`crates/pkm-core/src/tasks.rs:24`) reads `.frostflake/tasks.json`; hosts: `taskFilter()` (D `task_filter`, W `core.taskFilter`); MCP `task_filter` | None for read. |
| Write the global task filter from Settings | UI-ONLY (mechanism READY) | Generic: `writeConfig(".frostflake/tasks.json", …)` — D `write_config` command, W `browserHost.writeConfig` (path-checked by `pkm_config_path`), S session host (read-only sessions refuse) | No dedicated host method needed; Codex writes the JSON through `writeConfig`._ui-spec says exactly this. |
| Add a task ("+" creates in today's daily note by default) | READY | Core: `pkm_core::tasks::append_line` + `Vault::add_task` (`tasks.rs:202`, defaults target to today's daily note); hosts: `addTask` (D `add_task`, W `browserHost.addTask` via `core.addTask`); MCP `add_task` | None. |
| Edit a task (status toggle, due/scheduled/start/priority/repeat fields) | READY | Core: `plan_task_edit` (`metadata.rs:1043`, Dataview write form); hosts: `planTaskEdit` (D `plan_task_edit`, W `pkm_task_edit`); MCP: no dedicated task-edit tool — agents use `edit_note`/batch (acceptable; add only if needed) | None core-side. Completion date/reopen semantics are in the planner. |
| Tasks views: List (Overdue/Today/Next 7/No date + chips), Board, Eisenhower Matrix | UI-ONLY | Pure models exist: `listGroups`/`boardColumns`/`matrixQuadrants`/`applyChip` (`packages/ui/src/tasks-model.ts`) over `listTasks` data | Codex UI only. Matrix definitions (priority high/highest, due ≤2 days) are UI constants today — if they must become settings, use device settings or `.frostflake` config via `writeConfig` (READY). |
| `tasks` query block in a note rendered live | READY (core) | Core: `pkm_core::tasks_query` (parser + evaluator over the task index) + `Vault::query_tasks` (`crates/pkm-vault-fs/src/tasks.rs`); hosts: `queryTasks` (D `query_tasks`, W `pkm_tasks_query` over the stored index); MCP `query_tasks`; supported subset and differences in `docs/tasks-query.md` | Rendering/styling is the UI refactor's work; the core returns tasks, groups, and hide/show flags. |
| Ordinary checkboxes stay ordinary (filter excludes them) | READY | `tasks_filtered` under global filter (core) | None. |

## I. Comments

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| Parse Obsidian comments `%%…%%` incl. range marker `%%>%%` | READY | Core: `pkm_core::comments::comments` (`crates/pkm-core/src/comments.rs:179`) — kinds `range`/`word`/`block`, anchor + marker ranges, block range | None core-side. Semantics match the December 10 decision. |
| List comments of a note (core) | READY | Core `comments_json`; Vault `list_comments` (`crates/pkm-vault-fs/src/comments.rs:16`); MCP `list_comments` | None core-side. |
| Add/edit/remove comment as byte patch (core) | READY | Core: `add_comment` / `edit_comment_text` / `remove_comment` (`comments.rs`), Vault wrappers (`comments.rs:25/61/95`); MCP `add_comment`/`edit_comment`/`remove_comment` | None core-side. |
| Comments on desktop host | READY | Tauri commands `note_comments`, `add_comment`, `edit_comment`, `remove_comment` (`lib.rs`); `apps/desktop/src/tauri-host.ts:394–410` implements `listComments`/`planCommentAdd`/`planCommentEdit`/`planCommentRemove` (updated December 12: T1 wired) | None. |
| Comments on web host (WASM + browserHost) | READY | WASM `pkm_comments`/`pkm_comment_add`/`pkm_comment_edit`/`pkm_comment_remove` (`crates/pkm-web/src/lib.rs`), `core.ts` wrappers; `apps/web/src/browser-host.ts:942–953` implements the four `NoteHost` methods (updated December 12: T1 wired; server-mode inherits via `browserHost`; `sync-worker.ts` stubs still correctly throw) | None. |
| Comments UI: hidden in rich view, dotted-underline marking, Comments section in context panel | UI-ONLY | — | Codex UI over T1. Marking must differ from `==highlight==` (COMPONENTS). No further core gap. |

## Cross-cutting (spec + design kit, beyond A–I)

| Function | Status | Where it lives | Gap |
| --- | --- | --- | --- |
| Search: text query with folder + tag filters, cursors, hybrid ranking (BM25+dense when embedder present) | READY | Core: `SearchCriteria` + `Vault::search_criteria` (`crates/pkm-vault-fs/src/search.rs`, `search_filtered` kept as wrapper) with dense fusion in `hybrid` mode; `pkm_retrieval::search::{search_notes_criteria, SearchIndex::search_criteria}` shared by WASM `pkm_search`/`pkm_index_search`; hosts: desktop `search` command + `tauri-host`, browser-host, server-session; MCP `search` passes folder+tags+new criteria | None. |
| Search filters: type / property / date / semantic-only mode | READY | Core: `SearchCriteria { folder?, tags[], tag_match, note_type?, properties[{key,value}], updated_from/to, created_from/to, mode: bm25|hybrid }` in `pkm-retrieval` + `pkm-vault-fs`; invalid/inverted ranges → `invalid_search_criteria`; folder is a path segment (`Pro` ≠ `Projects/`); dates are inclusive frontmatter `updated`/`created`. No semantic-only mode: the embedder has no query-less ranking, so `hybrid` is the semantic offer (BM25 fallback without a model) | None. WEB-05 (Ctrl+K body hits) fixed in core + switcher. |
| Command palette "create" + deep-search entry | PARTIAL | Palette READY (above); create needs `createNote` (T5); deep search entry needs T4 filters | Codex after T4/T5. |
| Inbox view: list captures, process (flag/replace/move) | READY | Model: `inboxGroups`/`planProcess` (`packages/ui/src/inbox-model.ts`); execution via `planPropertyEdit`+`editNote` or `moveNote`; captures written by MCP `capture` (`crates/pkm-mcp` `capture_note`) | None. Inbox settings (filter/off/processing) are device settings today (`Settings.inbox*`); vault-synced inbox settings would use `writeConfig` — decide in UI chunk, mechanism READY. |
| Capture creation (agents) | READY | MCP `capture` (title/body/source/folder/tags → `<folder>/<title>.md` with `inbox:` + `created`) | Phone quick-capture/widget and web clipper are later features (spec); they need `createNote`/file write (T5) when built. |
| Objects: list types, create object (template+frontmatter+base) | READY | Core: `TypeSet::parse`/`plan_object`/`plan_type_base` (`crates/pkm-objects`), `Vault::object_types`/`create_object` (`objects.rs`); hosts: `objectTypes`/`createObject` (D/W), WASM `pkm_object_types`/`pkm_create_object`; MCP `list_object_types`/`create_object` | None. Kind-mismatch refusal works on all hosts (README). |
| Objects: save types file from Settings | READY | `Vault::save_object_types` (validated, revision-checked); hosts `objectTypesFile`/`saveObjectTypes` (D/W); MCP: no save tool (agents read/create only) | None UI-side. |
| Daily: open/create day's note, list days, template, carry-over | READY | Core: `pkm_daily::daily_path`/`plan_daily_note` (`crates/pkm-daily`), `Vault::daily_note`/`list_daily_notes` (`crates/pkm-vault-fs/src/daily.rs`, carry-over of unfinished tasks); hosts: `dailyNote`/`listDailyNotes` (D/W), WASM `pkm_daily_*`; MCP `daily_note`/`list_daily_notes` | None. |
| Daily settings persistence (folder/format/template/outliner/carry-over) | PARTIAL | Settings fields exist on device: `Settings.daily*` (`settings.tsx`), mapped by `dailySettings()` (`packages/ui/src/daily-model.ts`); vault-side there is no daily config file (`writeConfig` mechanism READY but unused for daily) | Spec says Settings → Daily notes; whether it syncs per vault is a product choice. If per-vault: add `.frostflake/daily.json` read/write via `writeConfig` + host read (T9, shared with line width). Editor/outliner switch moving to Settings only is Codex UI. |
| Canvas: view/edit cards, groups, connect, add file/text/group/link, move with group, delete | READY | Core: `pkm_core::canvas::plan_changes`/`edit_card` (`crates/pkm-core/src/canvas.rs`); hosts: `planCanvasEdit`/`planCanvasChanges` (D `plan_canvas_edit`/`plan_canvas_changes`, W `pkm_canvas_edit`/`pkm_canvas_changes`); MCP `edit_canvas_card`/`change_canvas`; UI `CanvasView` | None. Creating a new `.canvas` file = file write through batch/store (READY generic). No source mode (by design). |
| Excalidraw: read/save/create `.excalidraw.md` + `.excalidraw`, embeds | READY | Core: `pkm_excalidraw::host::{read_json, save_json, new_json}` (`crates/pkm-excalidraw/src/host.rs`); hosts: `readDrawing`/`planDrawingSave`/`createDrawing` (D, W incl. `pkm_drawing_*`); MCP `read_drawing`/`create_drawing`/`edit_drawing`; UI editor/embeds | None. |
| Tags: tree, filter, rename | PARTIAL | Core: `Vault::tag_tree` (`crates/pkm-vault-fs/src/tag_tree.rs:27`), `pkm_retrieval::tags` (`tag_tree_json`, rename planning); MCP `list_tags`/`rename_tag` (+preview); D command `tag_tree` (`lib.rs:361`); WASM export `pkm_tag_tree` (`crates/pkm-web/src/lib.rs:2357`) | No `NoteHost` tag method and no W-host wiring (rechecked December 12: `core.ts` still does not wrap it, `browserHost`/`tauri-host.ts` still do not call it). Add `tagTree(prefix)` + rename planning to the contract/hosts (T12). README already flags "the tag panel waits for the UI pass". |
| Pinned notes (sidebar; stored in vault `.frostflake/` so they sync) | READY | Core: `pkm_core::pinned` planner (`crates/pkm-core/src/pinned.rs`), `Vault::list_pinned`/`pin_note`/`unpin_note`/`move_pinned` (`crates/pkm-vault-fs/src/pinned.rs`); hosts: `listPinned`/`pin`/`unpin`/`movePinned` (D commands `list_pinned`/`pin_note`/`unpin_note`/`move_pinned`, W `pkm_pinned_plan` via `core.pinnedPlan`); MCP `list_pinned`/`pin_note`/`unpin_note`. Batch move/delete rewrite the entry in the same journaled batch (desktop; web host plans it likewise). See `docs/pinned.md`. | The sidebar Pinned section itself is the UI pass. |
| Explorer: Files tree, folder paging, file kinds | READY | `listFolder`/`listPaths` (D/W), `folderPage`/`kindFromName` (`packages/ui/src/tree.ts`), `fileKind` (core `pkm_core::file_kind::classify`, D/W) | None. |
| Explorer: Objects mode (types → bases), Tags mode | PARTIAL | Objects: `objectTypes` READY, explorer switch exists (UI). Tags: blocked on tagTree host gap (T12) | Codex UI after T12. |
| Move/rename note with link updates | READY | Core: the pure link-update planner `pkm_retrieval::link_update::plan_link_updates` (`crates/pkm-retrieval/src/link_update.rs`), shared by desktop, web, and MCP; desktop move planning in `crates/pkm-vault-fs/src/moves.rs` + `preview_batch` link updates; hosts: `moveNote`/`renameNote` (D via the batch move, W via the store with the shared `pkm_plan_move_links` planner — every inbound link rewritten in its own style on both hosts, revision-checked, refused before writing on any problem) | None. INBOX "move" processing uses the same host path on web. |
| Delete note with broken-link report | READY | Core: batch `Delete` op (`crates/pkm-vault-fs/src/batch.rs`, journaled and recoverable like other batch ops; broken links from the shared `plan_broken_links` planner); hosts: `deleteNote`/`planDelete` (D via the batch delete, W via the store `removeIf` with a revision check); MCP `delete_note` (write-gated, dry-run preview) | None. Deleting breaks inbound links by design; both hosts report them. |
| Batch writes with preview (agent/MCP path) | READY | Core: `Vault::preview_batch`/`apply_batch` (`crates/pkm-vault-fs/src/batch.rs`); MCP `preview_batch`/`apply_batch`; D `preview_batch`/`apply_batch` commands | Web host: `capabilities().batch = false` (`browserHost`) — correct: browser writes are single-file. UI must not offer batch on web. |
| Attachments: open by type (images incl. conversion, PDFs, text read-only, CSV grid, other→default app/download) | READY | Core: `pkm_core::file_kind::classify`, `Vault::file_kind`/`read_attachment`/`read_text`; hosts: `fileKind`/`attachmentUrl`/`convertImage`/`readText`/`openExternal` (D incl. Android intent, W blob/download); server mode attachment load-on-open | None for opening. |
| Attachments: insert into note (pick/paste/drag file → vault file + embed link) | READY | Core: `pkm_core::attachments::plan_attachment` (Obsidian `attachmentFolderPath` else `Attachments/`, unique `name 1.ext`, traversal refused) + `Vault::import_attachment` (staged no-replace write, never follows symlinks); hosts: `importAttachment`/`importPaths` (D `import_attachment`/`import_paths`, W store write with null expected); editor paste/drop and explorer drop in the shared UI | None. WEB-04 fixed in core + editor wiring. |
| External file reveal / open-in-tab / open-external labelling | READY | `revealInFolder` (desktop only, null on web/mobile), `canOpenInTab` (browser only), `openExternalLabel` per host | None. |
| Sync status, settings toggles + exclude patterns (`.frostflake/sync.json`) | READY | Core/hosts: sync engine `crates/pkm-sync*`, `pkm_sync::excludes` shared rule; UI `sync-config.ts`/`sync-rules.tsx`; README: Settings → Sync toggles merged Dec 10 | None (per README). Device list/management: see next row. |
| Sync & devices: device list, remove device, pairing (mesh + server), recovery kit | PARTIAL | Core: mesh `crates/pkm-mesh*` / `pkm-mesh-native::setup`, server `pkm-sync-setup` (`devices()`, `pkm-sync-native/src/setup.rs:769`); hosts: desktop `sync_setup.rs` commands (mesh kit/group/add-device/pairing/find-devices + server devices), web `setup-host.ts` (server pairing via worker; mesh pairing unsupported returns null) | Mostly READY; gaps are platform-shaped: web cannot do LAN mesh pairing (no listening socket) — document, don't fake. Recovery-kit entry from an existing kit "comes with the UI pass" (README) — Codex UI over the setup host. MCP has no pairing tools (correct). |
| Recovery: list/read/acknowledge/prune recovery versions | PARTIAL | Core: `Vault::recovery_summaries`/`recovery_report`/`acknowledge_recovery`/`prune_recovery` (`crates/pkm-vault-fs/src/recovery_report.rs`); D commands `list_recoveries`/`read_recovery`/`acknowledge_recovery`/`prune_recovery` + `can_recover`; MCP `list_recoveries`/`read_recovery`/`acknowledge_recovery`/`prune_recovery` | Web: `capabilities().recover = false`, no host methods (browser store has no recovery journal). Recovery-kit *save* (sync) is separate and READY above. If web recovery UI is wanted, it needs a browser-side journal design — otherwise hide on web (T16 decides). |
| Conflict copies: list, compare, resolve | READY | Core: `Vault::conflict_copies`/`resolve_conflict` (`conflicts.rs`), compare/kinship (`pkm_core::compare`); hosts: `listConflicts`/`compareConflict`/`resolveConflict` (D/W incl. WASM `pkm_conflicts`/`pkm_compare`/`pkm_kinship`/`pkm_moved_note`). Legacy copies only: new conflicts pend as records (sync step 2), no new copy files are written | None for legacy copies. MCP `list_sync_conflicts` + `sync_status` (+ `list_pending_conflicts`/`resolve_pending_conflict`) cover agents. |
| Version history per note (list versions w/ time+device, compare, restore as new version) | READY (core/hosts, no UI) | Updated December 12 (T17 done): core `pkm_core::versions` + sync `list_note_versions`/`read_note_version`, server `GET /files/{file}/versions`, mesh log readers, `Vault::note_versions`/`read_note_version`/`restore_note_version` (`versions.rs`, typed `no_history`); desktop commands `note_versions`/`read_note_version`/`restore_note_version`, web `listNoteVersions`/`readNoteVersion` (restore via `editNote`), optional `NoteHost` methods (`host.ts:660–673`), MCP read-only `list_note_versions`/`read_note_version` | No history UI yet (Codex owns the screen). Local (unsynced) vaults have no history source — UI must say so. |
| Agent dock / chat over MCP (Meta: connection state, scopes, chat tab) | MISSING (client) | Server side READY (`crates/pkm-mcp` full tool set). No chat client found (`agent-dock.tsx` is a placeholder per README/spec) | UI chunk builds the client against MCP HTTP/stdio. No core gap except: MCP lacks `graph`/`backlinks`/`tagTree` (host) tools if the agent UI wants them (T12 optional). Scopes come from `vault_access` (READY). |
| Welcome branding animation (Hexafold fade, snowfall, reduced-motion off, setting to disable) | UI-ONLY | Tokens/CSS only (`--color-snow` in themes; reduced-motion media query in `tokens.css`/`ui.css`) | Codex UI. Snowfall on/off setting = device setting (UI-ONLY). No core function. |
| i18n keys scaffold (stable keys, English defaults) | MISSING | — (UI strings are hard-coded English; no i18n module found) | Not a core function. UI-chunk foundation task: string catalogue + key convention. Listed so Codex budgets it; no core/host work. |
| Vault-kind adaptation in-app (offer detected Daily/Tasks/objects after Allow editing) | PARTIAL | Detection READY (above); applying detected conventions = writing `.frostflake/tasks.json` / daily settings / types — mechanisms READY (`writeConfig`, `saveObjectTypes`) | Product decision needed: which detected values become which files (T9 covers daily + types seeding from candidates). Codex UI after T9. |

## Summary counts

Counted rows above (one row = one user-facing function). The December 11
counts were 112 total / 55 READY / 28 PARTIAL / 9 MISSING / 20 UI-ONLY.
Recounted December 12 in code terms (118 table rows): **READY 74,
PARTIAL 19, MISSING 4, UI-ONLY 21** (the December 11 arithmetic did not
reproduce from the rows even before the status updates above; the row
count changed as T1–T17 rows were marked READY in place).

(READY includes rows whose only remaining work is Codex UI on top of a
complete core+host path. PARTIAL rows name the exact missing host binding
or core piece.)

## Prioritised core tasks to close the gaps

Each task is sized for one Iris task: one goal, named files/interfaces,
tests with a failing test first where a bug is fixed. Order = priority for
unblocking the Codex UI chunks (A first, then B/C, E, F/G, H, I).

### T1. Wire comments into both note hosts (unblocks I) — DONE (rechecked December 12)

- Goal: `listComments`, `planCommentAdd`, `planCommentEdit`, `planCommentRemove`
  work on desktop and web (server-mode inherits). Done:
  `tauri-host.ts:394–410` and `browser-host.ts:942–953`.
- Files: `apps/desktop/src/tauri-host.ts` (call existing `note_comments`,
  `add_comment`, `edit_comment`, `remove_comment` in
  `apps/desktop/src-tauri/src/lib.rs:1484-1575`),
  `apps/web/src/browser-host.ts` (delegate to `core.comments`/
  `planCommentAdd`/… in `apps/web/src/core.ts`, WASM already in
  `crates/pkm-web/src/lib.rs`).
- Interfaces: existing `NoteHost` comment methods (`packages/ui/src/host.ts:313-326`); no contract change.
- Tests: host-level test per platform that adds a range comment
  (`%%>%%` marker form) and reads it back; existing core tests in
  `crates/pkm-core/tests/comments.rs` must stay green. Verify no byte
  outside the comment changes.

### T2. Table structural planners in core (unblocks E)

- Goal: byte-patch planners for Markdown tables: insert row above/below,
  delete row, insert column left/right, delete column, move row/column,
  sort by column (stable, numeric-aware), plus render helpers for
  Markdown/CSV export of one table unit.
- Files: `crates/pkm-core/src/table.rs` (new fns beside `set_cell`),
  JSON wrappers in `crates/pkm-web/src/lib.rs` (`pkm_table_*`),
  `apps/web/src/core.ts`, `packages/ui/src/host.ts` (`planTableEdit`),
  desktop commands in `apps/desktop/src-tauri/src/lib.rs`, MCP tool
  `plan_table_edit` in `crates/pkm-mcp/src/main.rs` (dry-run capable).
- Interfaces: `plan_table_edit(source, start, end, edit) -> Option<Patch>`
  mirroring `table_cell_edit_json`; edit enum
  `{insert_row|delete_row|insert_column|delete_column|move_row|move_column|sort}`.
- Tests: golden byte-preservation tests (padding, delimiter row, escaped
  pipes, CRLF, formula comments `%% =… %%` stay attached to their cell and
  references re-evaluate via T3); idempotence with `recalculate_table`.

### T3. Expose table recalculation to the UI hosts (unblocks E formula bar) — READY

- Goal: `recalculateTable(source, unit)` reachable from `NoteHost` on D and W.
- Files: `crates/pkm-web/src/lib.rs` already exports `pkm_table_recalculate`
  — add the wrapper in `apps/web/src/core.ts` (`Core.recalculateTable`) and
  `browserHost`; desktop: add `plan_table_recalc` call-through in
  `apps/desktop/src/tauri-host.ts` (command exists, `lib.rs:1618`); contract
  method in `packages/ui/src/host.ts`. MCP `recalculate_table` already works.
- Tests: a table with `%% =SUM(…) %%` cells recalculates identically via
  desktop command, WASM wrapper, and MCP on the same fixture.
- READY: contract `recalculateTable(source, unit): Promise<Patch[]>` in
  `packages/ui/src/host.ts`; desktop `plan_table_recalc` command +
  `tauri-host` call-through; web `Core.recalculateTable` (WASM
  `pkm_table_recalculate`) + `browserHost`; MCP `recalculate_table` (dry-run
  planner is the same core call). Parity tests
  `t3_desktop_core_and_wasm_recalculate_identically_on_the_golden_fixture`
  and `t3_sum_cells_recalculate_identically_across_hosts`
  (`crates/pkm-web/tests/table_recalc_parity.rs`) plus the existing MCP
  dry-run tests prove identical patches on the shared fixture.

### T4. Full search filters in contract and hosts (unblocks A search tab) — READY

- Goal: folder, tag, type (frontmatter `type`), property (key=value),
  date range (updated/created), and mode (`bm25`|`hybrid` — semantic-only
  only if the embedder model supports query-less ranking; otherwise hybrid
  is the semantic offer) — same criteria on D, W, S, and MCP.
- Files: `crates/pkm-vault-fs/src/search.rs` (`search_filtered` extended
  with a `SearchCriteria` struct, keeping the current signature as a
  wrapper), `packages/ui/src/host.ts` (`search(query, criteria?, cursor?)`),
  `apps/desktop/src-tauri/src/lib.rs` (`search` command),
  `apps/web/src/browser-host.ts` (filter in JS over store notes before
  `core.search`, or extend `pkm-search` request in `crates/pkm-web`),
  `apps/web/src/server-session.ts` (index search criteria),
  `crates/pkm-mcp/src/main.rs` (`search` tool inputs).
- Tests: one fixture vault; each filter alone and combined returns the same
  path set on Vault, MCP, desktop command, and WASM; cursor stability under
  filters (existing fingerprint rules).
- READY: `SearchCriteria` (folder, tags + `tagMatch`, `noteType`,
  `properties`, `updatedFrom`/`updatedTo`, `createdFrom`/`createdTo`, `mode`)
  in `packages/ui/src/host.ts` with
  `search(query, criteria?, cursor?): Promise<SearchPage>`; core
  `SearchCriteria` in `pkm-retrieval` shared by `Vault::search_criteria`
  (`search_filtered` kept as a wrapper), the WASM `pkm_search` /
  `pkm_index_search` requests, the desktop `search` command and MCP
  `search` inputs; `browserHost` and `server-session` pass criteria and
  cursor through. Invalid or inverted date ranges are refused as
  `invalid_search_criteria` on every host. Parity tests
  `t4_filters_give_the_same_path_set_on_vault_web_and_index` and
  `t4_cursor_stays_stable_under_filters_and_expires_on_criteria_change`
  (`crates/pkm-web/tests/search_parity.rs`) cover each filter alone,
  combined, hybrid mode, and cursor expiry under changed criteria; the
  desktop command and MCP both call `Vault::search_criteria`, so their
  path sets are the Vault's by construction.

### T5. Plain-note creation on desktop and web hosts (unblocks B, @ menu, quick capture) — READY (core + hosts; UI control in the user's UI pass)

- Goal: `createNote` (+ template variant) in `NoteHost` on D and W:
  plan via `Vault::plan_note` (`crates/pkm-vault-fs/src/typed.rs`) /
  `pkm_new_note` (WASM exists), write via batch (D) / store write (W)
  with collision errors matching MCP `create_note`.
- Files: `packages/ui/src/host.ts`, `apps/desktop/src/tauri-host.ts` +
  new `create_note` command in `apps/desktop/src-tauri/src/lib.rs`,
  `apps/web/src/browser-host.ts` (uses `core.newNote`).
- Tests: create colliding/valid titles on both hosts; second create errors
  `exists`; bytes match MCP `create_note` for the same request.

### T5b. Attachment import into the vault (unblocks C image/embed actions) — READY

- Goal: `importAttachment(bytes, name, folder?) -> path` on D and W
  (unique-name rule, size cap note), so the editor can insert `![[path]]`.
- Files: `packages/ui/src/host.ts`, `apps/desktop/src-tauri/src/lib.rs`
  (new command; write through Vault batch create), `apps/web/src/browser-host.ts`
  + `apps/web/src/storage.ts` (`writeIf` with null expected).
- Tests: same bytes imported twice → two distinct paths, neither overwritten;
  path traversal names refused.

### T6. Default-vault seeding: layout, types files, starter notes (unblocks B)

- Goal: one core function `seed_default_vault(plan) -> Vec<file writes>`
  producing: `.frostflake/types.json` (default types, T7), Templates/,
  Inbox base + Tasks base + Daily folder conventions, and starter notes
  (links, tags, objects, daily, tasks, tables examples — short files).
  Called by desktop `create_vault` and web `VaultList::create`; idempotent
  (refuses non-empty target like `prepare_new`).
- Files: `crates/pkm-vault-fs/src/lib.rs` (new `seed.rs` or in `typed.rs`),
  `apps/desktop/src-tauri/src/lib.rs` (`create_vault`), `apps/web/src/vaults.ts`
  + `apps/web/src/vault-host.ts` (plan from WASM `pkm_seed_plan`, write via store).
- Interfaces: `seedPlan(profile) -> {path, source}[]` pure core function;
  hosts only write bytes.
- Tests: seeded vault opens in Obsidian-shaped checks (files parse, types
  validate via `TypeSet::parse`, starter daily note has a `#task` task);
  re-running seed on a non-empty vault writes nothing.

### T7. Ship default object templates + template-from-fields generator (unblocks B)

- Goal: (a) template texts for Note/Person/Project/Meeting/Book/Idea/Task
  in core (consumed by T6 seeding and by `create_object`); (b)
  `template_from_fields(type_name, properties) -> String` generating a
  template note whose frontmatter declares exactly those keys.
- Files: `crates/pkm-objects/src/lib.rs` (next to `plan_object`/`plan_type_base`),
  `crates/pkm-profile/src/lib.rs` (extend KINDS list or add default-types const),
  WASM/MCP/desktop pass-throughs only if Settings needs them server-side.
- Tests: every generated template renders through `plan_object` without
  `missing_template`/`invalid_template`; frontmatter keys == declared
  properties; custom field list round-trips.

### T8. Block move/transform planners (unblocks C block handle) — DONE (merged `acaf3c1`)

- Goal: `plan_block_move(source, unit_hashes, before_hash)`,
  `plan_block_transform(source, unit_hash, kind)` (heading/paragraph/list/
  quote/task/code), `plan_block_duplicate`, `plan_block_delete` — each one
  patch (or patch list) with byte preservation outside the touched blocks,
  proven by test.
- Files: `crates/pkm-core/src/transaction.rs` or new `blocks_edit.rs`;
  JSON wrappers in `crates/pkm-web/src/lib.rs`, `packages/ui/src/host.ts`
  (`planTransaction` steps may suffice if planners emit steps — prefer
  emitting `Step[]` so hosts need no new commands), desktop via existing
  `plan_transaction`.
- Tests: move middle block to top/bottom; transform preserves inline
  content; duplicate/delete of first/last block; CRLF note stays CRLF
  outside the edit.

### T9. Vault-scoped settings files: daily, line width, appearance-adjacent (unblocks A/C settings)

- Goal: define `.frostflake/daily.json` (folder/format/template/outliner/
  carryOver) and `.frostflake/view.json` (`lineWidth: "readable"|"full"`)
  with core parse/validate/defaults; hosts read via existing config reads
  and write via `writeConfig` (D/W/S all READY mechanisms). Decide in the
  same task whether appearance density stays device-only (recommended).
- Files: `crates/pkm-core/src/` new `vault_settings.rs` (or extend
  `tasks.rs` pattern), `packages/ui/src/host.ts` (typed helpers),
  `packages/ui/src/daily-model.ts` + `settings.tsx` (consume; UI wiring
  stays Codex's), WASM wrappers in `crates/pkm-web`.
- Tests: missing file → defaults; malformed JSON → typed error, nothing
  written; round-trip preserves unknown keys? (decide: no — whole-file
  validated like `types.json`).

### T10. Tasks query block evaluation (unblocks H/I query rendering)

- Goal: core parses the Tasks-plugin query subset used in notes
  (`tag`, `due`, `done`/`not done`, `sort by`, `group by`) and evaluates it
  over `list_tasks` results, returning ordered `VaultTask[]`.
- Files: `crates/pkm-retrieval/src/metadata.rs` (beside `tasks_filtered`)
  or `crates/pkm-core/src/tasks.rs`; WASM wrapper; `NoteHost` optional
  `queryTasks(query)`; MCP gains `query_tasks` only if agents need it.
- Tests: fixture vault with mixed tasks; each query clause; unknown clause
  → typed error naming the clause (UI shows source line, never crashes).

### T11. Base definition validation/planning (unblocks G base editor)

- Goal: `validate_base(source) -> Result<Base, Vec<String>>` +
  `plan_base_save(existing, new) -> Patch` (body replace, frontmatter-safe)
  so a base editor never writes invalid YAML.
- Files: `crates/pkm-retrieval/src/bases.rs` (`Base::parse` exists — expose
  errors cleanly), `crates/pkm-vault-fs/src/bases.rs`
  (`Vault::plan_base_save`), host pass-throughs.
- Tests: valid table/list/cards definitions parse; broken filter/view
  errors name the part; save patch touches only the base body.

### T12. Tag tree + per-note similar + (optional) backlinks/graph on MCP (unblocks D context panel, explorer Tags)

- Goal: `tagTree(prefix?)` and `similar(path, limit)` in `NoteHost` on D
  and W; rename planning (`plan_rename` exists in `pkm_retrieval::tags`)
  exposed read-only-plan + apply via batch.
- Files: `packages/ui/src/host.ts`, `apps/desktop/src/tauri-host.ts`
  (existing `tag_tree` command), `apps/desktop/src-tauri/src/lib.rs`
  (new `note_similar` command over `similar_pairs` filtered by path, or a
  core `Vault::similar_notes`), `apps/web/src/core.ts` (wrap
  `pkm_tag_tree` — export exists), `apps/web/src/browser-host.ts`
  (aggregate per-note tags like `listTasks` does).
- Tests: same fixture → same tree JSON on D/W/MCP (`list_tags` already
  returns it on MCP); `similar` returns pairs containing the path, best
  first, limit honoured.

### T13. Mermaid visual editor — later slice, decide storage first

- Goal: flowchart visual editor with Visual/Source switch was designed
  (COMPONENTS final refinements) but not started. Before Codex builds UI,
  decide the core contract: parse Mermaid subset → diagram model →
  emit Mermaid source (lossless for unsupported constructs: keep source).
- Files: new `crates/pkm-mermaid` (or UI-only in `packages/ui/src/mermaid-view.tsx`
  if the model stays client-side — preferred, since rendering is already
  client-side via Pele).
- Tests: round-trip flowchart fixtures; unsupported diagram types return
  `unsupported` and keep original source byte-identical.
- Recommendation: UI-only model (no core crate) unless MCP/agent editing
  of diagrams is wanted. Listed last among editor items.

### T14. Pinned notes file in vault settings (unblocks sidebar Pinned) — DONE

- Done: `.frostflake/pinned.json` (`{"pinned": [...]}`) with the pure
  planner in `pkm_core::pinned` (order, duplicates refused, unknown fields
  kept, byte-stable formatting), the vault layer in
  `crates/pkm-vault-fs/src/pinned.rs` (revision-checked writes, missing
  entries reported, malformed files never rewritten), hosts
  `listPinned`/`pin`/`unpin`/`movePinned` (desktop commands, web
  `pkm_pinned_plan`), MCP `list_pinned`/`pin_note`/`unpin_note`. A batch
  move/delete updates the entry in the same journaled batch; the web host
  plans it the same way. See `docs/pinned.md`.

### T15. Web move must rewrite links or be disabled (correctness, unblocks explorer move on W) — DONE

- Done: the pure link-update planner moved to `pkm_retrieval::link_update`
  (`plan_link_updates`/`plan_broken_links`), exported from `crates/pkm-web`
  as `pkm_plan_move_links`/`pkm_plan_broken_links`; browser `moveNote`
  plans with it over the store's notes, preflights every planned file's
  revision, refuses on any problem before writing, then applies each
  note's edits atomically. `renameNote`, `deleteNote`, and `planDelete`
  exist on both hosts; the desktop delete is a journaled batch `Delete`
  op and MCP has `delete_note`. External-vault link style follows the
  existing link's own kind (no `.obsidian/app.json` conversion), identically
  on both hosts.
- Files: `crates/pkm-retrieval/src/link_update.rs`,
  `crates/pkm-vault-fs/src/link_update.rs` (disk walk + scopes),
  `crates/pkm-web/src/lib.rs`, `apps/web/src/core.ts`,
  `apps/web/src/browser-host.ts`, `apps/desktop/src/tauri-host.ts`,
  `crates/pkm-vault-fs/src/batch.rs` (Delete op),
  `crates/pkm-mcp/src/main.rs` (`delete_note`).
- Tests: `crates/pkm-retrieval/tests/link_update.rs` (planner byte cases);
  `scripts/web_spike.mjs` rename-delete scenario (move, rename, delete,
  stale-refusal, byte-exact inbound links); `scripts/desktop_window.mjs`
  rename/delete section (read-only refusal); MCP `delete_note` smoke in
  `scripts/smoke_mcp.py`.

### T16. Decide web recovery surface (unblocks settings/recovery UI honesty)

- Goal: either (a) document+hide recovery on web (`capabilities().recover`
  already false — UI must hide the section), or (b) design a browser-side
  recovery journal. Recommendation: (a) for this UI round; record the
  decision in `docs/verification.md`.
- Files: docs only, unless (b) is chosen (then `apps/web/src/storage.ts` +
  `browser-host.ts` new methods).

### T17. Version history read/restore over sync versions (unblocks spec item 10) — READY

- Goal: `list_note_versions(path) -> [{revision, time, device, size}]`,
  `read_note_version(path, revision)`, restore = write that source as a
  new version through the normal revision-checked edit. Sources: sync
  server versions / mesh append-only logs (already kept, per spec).
- Files: `crates/pkm-sync/src/` (version listing API), `crates/pkm-vault-fs`
  (`Vault::note_versions` façade), hosts: D command + W (server-mode
  session store keeps versions? verify), MCP read-only `list_note_versions`
  (restore via existing `edit_note`).
- Tests: two synced edits → two versions listed; restore creates a third
  version equal to the first; unsynced local vault → typed `no_history`.
- Note: largest task here; schedule after T1–T5.
- Status (December 12): done, branch `iris/t17-version-history`. Core:
  `pkm_core::versions::NoteVersion`; sync engine
  `list_note_versions`/`read_note_version` over the new server
  `GET /files/{file_id}/versions` endpoint (every retained version,
  sealed; an older server falls back to the changes feed); mesh
  `Replica::note_versions`/`read_note_version` over the append-only logs
  (the one retention reader compaction can change). Façade:
  `Vault::note_versions`/`read_note_version`/`restore_note_version` with
  scope checks and typed `no_history`/`version_not_found`; restore is an
  ordinary revision-checked whole-file edit. Hosts: desktop commands
  `note_versions`/`read_note_version`/`restore_note_version`, web
  `listNoteVersions`/`readNoteVersion` WASM bindings through
  `SyncRunner`/worker (restore via `editNote`), optional `NoteHost`
  methods; MCP read-only `list_note_versions`/`read_note_version`
  (restore via `edit_note`). No UI (Codex owns the history screen).

### Explicitly not core tasks (Codex/UI owns, no core gap)

Tabs model + restore, panel widths per device/vault UI, second editor,
title-bar window chrome (desktop host config excepted, see chunk A),
density field wiring, settings screens, search tab UI, welcome screen,
source mode view, block handle UI (after T8), grid UI (after T2/T3),
graph UI/filters UI, tasks views UI (after T10 for query blocks),
comments UI (after T1), agent chat client, i18n catalogue, snowfall
animation, starter-note *texts* (Codex may author copy; T6 provides the
mechanism), MCP graph/backlinks tools unless agents request them.

## Verification note

Grepped at `fe5c2bc4` (origin/main, December 11). Key host inventories:
desktop commands (70) in `apps/desktop/src-tauri/src/lib.rs`; `NoteHost`
members in `packages/ui/src/host.ts`; browser host implements all
mandatory members and all optional except `similar`, which no host
implements (December 12 recheck: the four comment methods are now wired
on D and W); MCP tools in `crates/pkm-mcp/src/main.rs` —
`search`, `similar_pairs`, `query_base`, `detect_conventions`, `capture`,
`list_tasks`, `task_filter`, `add_task`, `daily_note`, `list_daily_notes`,
`create_object`, `list_object_types`, `create_note`, `list_note_types`,
`list_comments`, `add_comment`, `edit_comment`, `remove_comment`,
`read_sheet`, `set_cell`, `recalculate_table`, `change_canvas`,
`edit_canvas_card`, `read_drawing`, `create_drawing`, `edit_drawing`,
`list_tags`, `rename_tag`, `list_recoveries`, `read_recovery`,
`acknowledge_recovery`, `prune_recovery`, `sync_status`,
`list_sync_conflicts`, `vault_access`, `read_note`, `edit_note`,
`preview_batch`, `apply_batch`, `list_notes`, `resolve_citation`.
