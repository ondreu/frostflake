# UI coverage

Source audit snapshot: 4a40612 (December 11, 2026). Inspected the shared modules below and the reference's rendering entry points. This is static source evidence, not a runtime test. “Partial” means an example or control exists but does not demonstrate the complete production contract; “planned” means not verified as implemented. Update evidence with each affected UI change; do not infer completion from an HTML mock or fixture.

| Area / shared source | App evidence at snapshot | HTML reference gap | Snowbox / verification |
| --- | --- | --- | --- |
| add-property.tsx, type-editor.tsx, kind-tiles.tsx, base-values.tsx (links), file-properties.tsx, media.css | One window to add and change a property, Allow several with its picker, properties of a canvas, drawing and table in the side panel and the phone's sheet, the larger cover and picture (December 28, 2026) | No kit example of the side panel's card | `web_properties_probe.mjs`, desktop and phone, both themes |
| shell.tsx, mobile.tsx, workspace-tabs.tsx | Glacier shell, keyboard and pointer resizing, tab restore, native title strip, single-view phone navigation | Native window manager behavior and Android touch require device verification | `web_shell.mjs` on a disposable Snowbox copy; `web_mobile.mjs`; native assertions in `desktop_window.mjs` |
| settings.tsx, settings-catalog.ts, settings.css | Grouped pages, search, cards of rows, a searchable grid of color scheme pictures, light and dark chosen apart, nested pages on phones, both themes and densities, independent interface and editor type sizes | No kit example of the card that says settings are shared | `web_settings_probe.mjs` (old saved settings kept, every page, search, schemes found, chosen apart and applied at once, desktop and phone); `themes.test.ts` (every role, contrast, source and license of every scheme); density, focus return and sizes in `web_shell.mjs` |
| welcome.tsx | Notebooks with covers, delete/forget, new notebook, folder question, join, import, Snowbox | Approved December 25, 2026: snowy page | Host scenario, web_welcome / desktop_welcome; red Delete in the menu and the confirmation: `web_mesh.mjs --only common --shots` (December 28) |
| Android quick capture (`apps/desktop/src-tauri/android`), phone-native.ts | Native capture sheet, home screen widget, Photo in the add sheet and in a note | No kit example of the native sheet; it uses the Glacier colors as Android resources | `scripts/android_capture_smoke.sh` on an emulator. Not tried on a physical phone. |
| sync-page.tsx, sync-setup.tsx, pairing.tsx, code-scanner.ts, sync-rules.tsx, device-map.tsx, outside-network.tsx, own-server.tsx | First device, adding and joining by QR or short code with every failure, restore by words or passphrase, recovery challenge, LAN/server join, server setup, removing a device, own relay setup and its states, the own server beside the devices and its states, include/exclude patterns | Device graph alone insufficient; add setup/error/disabled/recovery and rules examples, using fake credentials only | Host scenario, existing server setup / mesh tests. `web_sync_page_probe.mjs` draws every state on desktop (light) and phone (dark) with made-up data. `web_mesh.mjs --only start,scan,ways --shots` goes through a new group, both ways to pair and changing the way in the browser, desktop and phone, both themes (December 28); `--only mailbox --shots` does so for "Also use my server" with a real server (December 29). The native windows run in CI only. |
| note-history.tsx, file-versions.tsx, history-view.tsx, history-compare.tsx, history-changes.ts, version-history.css | One version history for notes, tables, canvases, drawings, pictures and PDFs: by day, what changed in words, compared as the file is drawn, one Restore with Undo (December 31, 2026) | No kit example of the comparison; it uses the shared success and danger tokens | `web_version_history_probe.mjs`, desktop and phone, light and dark; [before and after](../testing/history-and-server-session-2026-12-31/README.md) |
| private-session.tsx, private-session.css, `apps/web/src/server-pages.tsx`, `signed-out.html` | Both private sessions on one page, bar, questions and end; Stay longer (December 31, 2026) | No kit example | `web_private_session.mjs`, `web_server_look_probe.mjs`, desktop and phone, light and dark; [before and after](../testing/history-and-server-session-2026-12-31/README.md) |
| share-dialog.tsx, share-links.tsx, share.css, private-session.tsx | Making a link and what it shares; links on the list, empty, locked and with guests; the question; the page of a guest: password, wrong, locked, asked, away, ended (January 1, 2027) | No kit example; the shared dialog, segments, list and session page | `web_private_session.mjs`, desktop and phone, light and dark; [below](#links-january-1-2027) |
| conflict-review.tsx | Differences, keep note/copy, restore, open both; permission/busy states | Add comparison and decision states | Conflict generated by test, never a fake production conflict |
| attachments.tsx | Previews in a File object, text, external file, audio | Add file viewers, broken/loading, external-open states | Media sample; binary PDF/audio fixtures pending |
| artefact-view.tsx, web-embed.tsx | Sandboxed HTML full screen, explicit web load/open browser | Add consent, blocked/loading and artifact fullscreen | Local artifact sample; remote embed opt-in test |
| artifact-runner.tsx, artifact-view.tsx, artifact-permissions-settings.tsx | Click-to-run, guest DOM preview, fullscreen, source fallback, named grants and revocation | Runtime controls only. Hearth is pending. | `web_embeds.mjs` and `desktop_embeds.mjs` passed on `b37dcc9eb03c`. Chromium screenshots and clicks checked 1440, 1280, 412 and 360 pixels across both themes and densities. Physical Android and WebView2 interaction are pending. |
| properties.tsx | Text, number, boolean, date, lists/tags, remove/add, read-only | Cover all types, validation and narrow layout | Projects/Glacier.md |
| tasks-view.tsx, task-parts.tsx, task-dialog.tsx, task-query.tsx, tasks.css | Panels in notes, linked task chips, one edit window, List/Board/Matrix, quick adding, query blocks with a click builder | Phone has its own layout with bottom sheets. Read-only vaults show the same tasks without controls. | `scripts/web_tasks_probe.mjs` (desktop and phone, both themes); `docs/testing/tasks-1222.md` |
| Object templates and views | Save template returns to Settings or the type. New view opens a named layout in the type base. | [Desktop and phone screenshots](../testing/template-and-view-buttons/) | `web_object_shell_probe.mjs --buttons-only --only=indexeddb` passed in Chromium at 1440×900 and 412×915, light comfortable and dark compact. Includes failed save and retry, unchanged frontmatter, and an external view and unknown key preserved around the insertion. |
| bases.tsx, base-layouts.tsx, base-panels.tsx, base-values.tsx, base-popover.tsx, base-new.tsx, preview-parts.tsx | Base views as tabs, quiet settings buttons with popovers (bottom sheets on a phone), values edited in place, unboxed direct Base embeds | Saves at once as minimal YAML patches, with Undo; unrelated keys, comments and views keep their bytes. A base written in a note, a rename with its count of notes, Delete in a row's menu (December 31) | `node scripts/web_bases.mjs`; `web_base_fixes_probe.mjs`, desktop and phone, light and dark |
| cell-selection.tsx, cell-drag.ts, bulk-change.tsx, file-bases.ts | Cells selected in bases and note tables with one bar (a bottom bar on a phone), rename and change kind in all notes with a preview, a list for every kind of file, the Guide on the welcome screen | No kit example of the cell bar; it uses the Glacier toolbar and tokens | `web_cells_probe.mjs`, desktop and phone, light and dark |
| markdown-grid.tsx, csv-grid.tsx, grid-row.tsx, grid-dialog.tsx, table-parts.tsx, sheet.tsx | One grid for CSV and Markdown tables: typing in the cell, move and fill by dragging, line selection, references by clicking, total into an empty cell, freeze, row and column operations, and exports; desktop and phone, light and dark | CSV cells starting with `=` compute in the core; values are shown, the CSV keeps the formula text. XLSX and CSV in and out say first what is lost (`sheet-files.tsx`, `sheet-import.tsx`, `web_sheet_files_probe.mjs`). | Mathematics.md, Budget.csv; `scripts/web_csv_grid.mjs`, `WEB_SPIKE_ONLY=markdown-grid` and `WEB_SPIKE_ONLY=sheet-bases node scripts/web_spike.mjs` |
| preview-parts.tsx, comments.tsx | Note/heading/block embeds, math/footnotes, code, images, tables, comments with a range underline and Context review | Tested byte-preserving add, edit and delete. Native focus still needs the branch gate. | Knowledge.md, Mathematics.md, `WEB_SPIKE_ONLY=comment-workspace node scripts/web_spike.mjs` |
| agent-dock.tsx | Resizable AI dock and an AI workspace with history, Agents (`ai-agents-page.tsx`), Skills and Connections (`ai-pages.tsx`, `ai-composer.tsx`, `ai-thread.tsx`, `ai.css`). Chats per vault with Older chats, the small chat's list and New chat, and artifacts on the whole panel (`artifact-page.tsx`), December 23. Nothing of AI shows until a model or an agent is set up. | Physical Android and the desktop agent runner by hand. | `web_ai_surfaces_probe.mjs`, `web_ai_chat_probe.mjs`, `web_ai_workspace_probe.mjs`, `web_ai_agents_probe.mjs` (desktop and phone, `--dark`), `web_ai_devices.mjs` (two devices); pictures in `docs/testing/ai-agents-2026-12-25/` and `docs/testing/ai-settings-2026-12-26/` |
| ai-connect.tsx, ai-connected.tsx, agent-device-ask.tsx, ai-connected.css, `AgentThread` in ai-thread.tsx | Connecting one's own agent by one copied instruction, the list with its switches and devices, the chat with a live answer, waiting, away, cut off, failed and stopped, December 30 | The Flatpak wording and "Program and folder" in the real Linux window; a real phone | `web_ai_outside_probe.mjs --screenshots DIR` (computer, phone and NAS over a real sync server); pictures, desktop and phone, light and dark, in `docs/testing/own-agent-2026-12-30/` |
| graph/canvas/Mermaid/Excalidraw | Full-panel graph with focusable links, ghost and similarity toggles, scope, pan and zoom. Canvas retains its edit and view tools. | Visual Mermaid editing is Planned. | Canvas and Mermaid seeds; `WEB_SPIKE_ONLY=graph-workspace node scripts/web_spike.mjs` |
| explorer, search, daily, inbox, object creation | Files and Objects, ordered vault-backed pins, Quick access, Deep search by words and by meaning with type, tag, folder and date filters, existing Daily and Inbox, native search with citations. Nested tags open tagged note lists; a previewed subtree rename writes one revision-checked batch and reports its recovery id; similar notes are ranked in Context and the graph. | Both themes, both densities and phone layout follow the example values. Template selection continues in chunk B. | `web_shell.mjs` exercises pins, filters, results and the offer of the model; `web_tags_search.mjs` and `desktop_tags_search.mjs` cover nested tags, byte-exact rename, ranked similar notes and the search. |

## Conventional UI slice 2 evidence (December 19)

`packages/ui/tests/context-menu-placement.test.ts` pins pointer anchoring: a menu opened at y=872 in a 900px window flips so its bottom edge is at the pointer (top=692 for a 180px menu) instead of jumping to 8, a menu at y=300 opens at the pointer, and the earlier tall-menu and phone-dock bounds still hold. `packages/ui/tests/context-menu-menus.test.ts` pins the tab and link menu contracts, read-only reasons and the F2/Delete hints.

`scripts/web_ui_slice2.mjs` (wired into `web_checks.sh`) runs against the real built web app on a synthetic OPFS vault at 1440x900 and 412x915: it checks the tab menu entries and shortcuts, Copy path, Reveal in Explorer selecting the row, view-only tabs, Close others/Close to the right, Rename through the Explorer inline row, Delete to Trash with Undo, and byte-exact preservation of every note outside the edited range. It also exercises the link menu (Open, Copy link) and measures placement near the bottom edge and above the phone dock. Captures go to `test-results/ui-slice2/` for desktop light/dark in both densities and phone light/dark. No new data operation was added; rename and trash call the existing revision-checked host commands. Pin is hidden because tabs have no pin capability, and Ctrl/Cmd+W is not advertised because the app does not handle it.

## Note workbook evidence (December 21)

The note workbook is exercised by `scripts/web_tables_grid_probe.mjs` on
Chromium and Firefox at desktop and phone sizes in both Glacier themes.
It checks selection before pointer release, editing and saving on close,
sheet changes, column-header sorting and filtering, CSV formulas across sheets, CSV
round trips, and XLSX formula and rich-text round trips. The probe writes
the evidence matrix under `test-results/grid-redesign` when
`FROSTFLAKE_GRID_EVIDENCE` points there. Run with `--before` against the
previous web build for matching baseline captures.

The toolbar follow-up checks direct Copy and Paste, the Calculate menu and
its result, the location of Export, and that the toolbar fits at 360 px.
The same probe captures the toolbar menus, empty and filled sheets, and sheet
tabs under `test-results/grid-toolbar-review`.

The clipboard follow-up checks HTML paste through the grid paste event, rich
HTML and Markdown copy, Markdown paste through the toolbar, preservation of
escaped pipes and inline marks, and byte-exact undo of each pasted range. It
captures More → Clipboard formats under `test-results/grid-clipboard-final`.

The viewport follow-up collapses and reopens both desktop panels, checks that
the wider grid gains columns and exposes Clipboard formats, Cells and direct
editing, view and import actions, and resizes the viewport vertically to check row coverage. Scrolling
to the bottom-right grows both axes. Panel changes and scrolling preserve
the source bytes. The collapsed-panel captures are in
`test-results/grid-viewport-review`.

## Hearth preparation

Reviewed the handoff contact sheet and mapped its 20 reference states to the [Hearth design and verification scope](hearth.md#acceptance-coverage). The Flamefold SVGs match the supplied source assets byte for byte. Solid reference colors passed text and control contrast for the checked pairs, with the input boundary at 3.67:1 dark and 4.27:1 light. Composited contrast, live interactions and production captures are pending.

## Hearth implementation evidence

The shared surface covers populated and empty Hearth, anchored Quick access search, local home preferences, fixed and scrolling grid projection, keyboard layout controls, phone order, artifact permissions, and the library's templates, saved definitions and import preview. `scripts/web_hearth.mjs --screenshots` uses a synthetic vault and writes captures to `test-results/hearth/`. `scripts/desktop_create_vault.mjs` verifies the native seed files and opens the default home in the real window. The production verification record tracks executed checks and remaining device coverage.

Arranging and the fire (December 25): `web_hearth_arrange_probe.mjs` drags, resizes and uses the keys on desktop and drags by finger on a phone, in both themes: neighbours move aside before the drop, the drop place is in sight on every step, Escape, a cancelled touch and letting go outside write nothing, one drop writes what was shown, unknown layout fields survive, and an older layout opens as it was. It also covers "No thanks" across a restart and the embers stopping. `hearth-grid.test.ts` holds the rules over 300 made-up dashboards.

## Tag and search connection evidence

The four `Planned` placeholders in `packages/ui/src` are gone. The Tags explorer lists nested tags with descendant note counts, opens the notes of a tag through `host.tagNotes`, filtered by the same shared descendant rule the tree counts, and previews a subtree rename before applying it. Desktop plans and applies rename as one standalone native batch item, so the plan hash, revision checks, journal and recovery id are the core's; the browser plans through the same `pkm-retrieval` core in WASM, journals the plan locally and applies revision-checked byte edits. Notes outside the read scope stay untouched, and read-only vaults see a browse-only tag tree.

Search (December 23): `search-results.tsx` draws one note row for Hearth, the switcher, the phone and Deep search; `web_search_probe.mjs` compares their lists, opens a note at its passage, uses every filter, and offers, stops, refuses, checks and removes the model on desktop and phone. `web_large_search_probe.mjs` holds the 10,000-note budget. Similar notes in Context and the graph use the existing shared TF-IDF core and show scores in rank order.

`packages/ui/tests/tag-actions.test.ts` pins the descendant filter, and the rename summary. `crates/pkm-retrieval/tests/tag_rename_json.rs` and `scripts/web_core_abi.mjs` pin byte-exact plans and the plan hash in both builds. The web and desktop scenarios run on disposable Snowbox copies, including both themes and densities and a phone viewport for the visual review.

## Design-first interpretation

The tables describe current capabilities and gaps, not a requirement to retain the current controls or workflows. Design the target interaction first, then adapt existing functions and core/host interfaces where necessary. Preserve safety and compatibility invariants. Record intended user outcomes and approved behavior changes; do not add every legacy control to the examples merely to achieve parity. Existing capabilities, unlike their current controls, are retained by default. A missing mock interaction is not permission to remove functionality. Seek explicit author approval for material restrictions, removal or change of purpose; prefer a proportionate adaptation.

## Additional source inspection

| Source | Current capability / design opportunity |
| --- | --- |
| editor.tsx, rich-editor.tsx | Preview/Source, reload, save and queued writes, lost-edit dismissal and Add text. Block editor (December 22): whole-block selection, cells edited in place, no Markdown in sight, one-row toolbar; `scripts/web_note_editor_probe.mjs` and `scripts/web_block_editor_probe.mjs` types and clicks through it on desktop and phone. Never-lose-text (WEX-01/WEX-02): persistent draft restore/merge on open and a both-versions conflict banner (Keep mine / Keep theirs / Copy) that survives reloads, verified by `scripts/web_drafts.mjs` (reload, two-tab merge, banner across reload, BOM/CRLF) and the desktop restart step in `scripts/desktop_window.mjs`. |
| graph.tsx | Local/whole vault, depth and ghost nodes; preserve scope/depth and distinguish unresolved links. Force navigation and semantic edges require runtime/core verification. |
| canvas-export.ts, canvas-view.tsx | Whole-board SVG and PNG from the canvas menu. Chromium desktop and phone, both themes, comfortable and compact, read-only board, 960 and 30,000 px wide. [Pictures](../testing/canvas-image/) and `scripts/web_canvas_image_probe.mjs`. |
| canvas-view.tsx, canvas-card.tsx, canvas-tools.tsx | Full-panel JSON Canvas editor (December 20): floating icon toolbar (text, note, media/file, group and link cards; undo/redo), zoom controls, connection dots storing `fromSide`/`toSide`, resize corners with a minimum size, snap guides and grid (Alt off), Shift and rectangle multi-select, Delete, selection bar (color, edge label, edit, zoom to selection), Markdown on text and note cards, a dot grid that pans and zooms, no instructional text. Link cards with title and address, larger text in new cards, equal-gap lines, fitting by a corner (December 24): `scripts/web_canvas_cards_probe.mjs`, screenshots in `docs/testing/canvas-1224/`. Evidence: `node scripts/web_canvas_probe.mjs`: desktop 1440x900 and phone 412x915, light and dark, screenshots in `test-results/canvas-probe/`; Obsidian-shaped fixtures in `crates/pkm-core/tests/fixtures/canvas/`. December 22: floating formatting toolbar, edge ends that move, live cards; evidence `node scripts/web_canvas_live_probe.mjs`, screenshots in `test-results/canvas-live/`. |
| mobile.tsx, dock.ts, phone-*.tsx, phone.css | One-hand phone layout (December 22): dock and Home tiles, bottom sheets with system back (`phone-history.ts`), note bar, toolbar on the keyboard, bottom search, capture with a kept draft, AI sheet, object tiles. Inspected at 412×915 light and 360×740 dark in Chromium (home, Hearth, explorer, note, toolbar states, sheets, search, capture, tasks, daily, objects); `web_mobile.mjs`, `web_object_shell_probe.mjs` and `web_side_panel_probe.mjs` cover it. Writing, the toolbar's slide, moving blocks, the way back, the status bar and the settings (December 23): `web_phone_touch.mjs`. A real keyboard and the system back gesture on an Android device are still to be checked. |
| hearth*.tsx, hearth*.css, hearth-card-sources.ts, hearth_templates/*.html | Hearth finish and built-in cards (December 22): first visit, card library, habit setup, note picker, card parts, message bar with Undo, card menu as a sheet on the phone. Inspected in Chromium at 1440×900 in both themes, 412×915 light and 360×740 dark, in compact and comfortable density; the probe also runs 1280×720 dark, 412×915 dark and 320×640 light; before and after in `evidence/hearth-1222/`. | Physical Android, screen reader and 200% zoom not run. | `web_hearth_cards_1222.mjs`, `web_hearth.mjs` (OPFS, IndexedDB), `web_fix_hearth_1214.mjs` |
| hearth-showcase-sources.ts, hearth-previews.tsx, artifact-motion.css, artifact-motion.ts | Picture cards and their previews (January 2, 2027): library, each card before and after a press, smallest, low, tall and wide, an empty vault. Inspected in Chromium at 1440×1180 and 412×915 in both themes, sheets in `docs/testing/hearth-pictures-2027-01-02/`. | A graphics card, a real phone, screen reader and 200% zoom not run. | `web_hearth_showcase_probe.mjs` |
| drawing-editor.tsx, drawing-excalidraw.tsx, drawing-embed.tsx | One bar with the way back, name and save state; reload latest / keep my drawing; library, tool lock and pictures in the menu; hand-drawn embed. Evidence: `docs/testing/diagrams-2/drawing-*.png`, `scripts/web_drawings_probe.mjs`. |
| preview-parts.tsx, embed-frame.tsx, pop-menu.tsx, pdf-embed.tsx, sound-embed.tsx, csv-table.tsx | Tables, images, files and embeds in a note: one bar, one menu, own PDF pages, calm CSV table (`note-embeds.md`). Evidence: `docs/testing/note-embeds/`, `scripts/web_embeds_look_probe.mjs`. |
| file-tab.tsx, file-page.tsx, picture-page.tsx, pdf-page.tsx, file-page.css | The page of a picture and of a PDF in the middle panel: one bar, tools with colours and widths below while annotating, a note card, a hint line above the page; laid out by the panel's width. Evidence: `scripts/web_annotate_probe.mjs` (light desktop, dark compact phone).. Desktop and Android apps not run by hand. |
| file-versions.tsx, pdf-annotation-list.tsx, pdf-annotation-list.css | Version history of a picture or PDF in the note history's layout; a PDF's annotations as rows under it in its File object, and the outline of the one that was opened. Evidence: `scripts/web_annotate_probe.mjs` (`versions` light desktop; `links-*` light and dark, desktop and phone). Desktop and Android apps not run by hand. |
| mermaid-view.tsx | SVG renderer and error handling; visual editor remains planned. Invalid source must stay editable. |
| explorer.tsx | Files/Objects; Tags disabled. Preserve tree expansion, drawing creation and object navigation. |
| object-page.tsx, object-chip.tsx, type-editor.tsx, type-change.tsx | Objects (December 22): properties under the title, relations, type panel, warning before a property goes, type change of many. Both themes at 1440x900, 1280x720, 412x915 and 360x800 in `scripts/web_objects_probe.mjs`. |
| bulk-change.tsx, bulk-change.css, type-editor.tsx | Dates and bulk changes of objects (December 22): dates in New type and Edit type, add dates, split a type, merge types, merge two objects, each with its preview and Undo. Clicked through on desktop and phone in both themes by `scripts/web_objects_probe.mjs`, which compares every byte after Undo. |
| new-object.tsx | Typed property form, type picker, Create/Cancel, disabled/busy states; single-column picker must not discard form. |
| context-panel.tsx | Context link rows and related notes; preserve link navigation and excerpts. |
| switcher.tsx | Quick access workspace plus Ctrl/⌘ K command palette with commands and the one search. Deep search has a dedicated workspace. |

## Supplemental component examples

[Interaction states](examples/interaction-states.html) supplies isolated visual proposals for conflict decisions, sync setup/rules, attachment states, external embed consent, typed properties, object creation, quick switcher, vault management, drawing recovery and invalid Mermaid source. These are mock controls, not production behavior or approved new scope. The original full-app mock is unchanged. Review with the author when a pattern introduces a visual decision.

## Remaining verification

Host-specific entry points, complete behavior paths, exhaustive cross-document consistency and real UI screenshots still need verification. Static source inspection cannot establish functional completion. Keep existing focused regression suites and use the Snowbox manifest for additional scenarios.

## Chunk C evidence (December 12, 2026)

Version history uses the vault's retained entries, with compare and revision-checked restore. The local-only empty state and return focus are covered by the block-controls browser test. The browser sync suite restores an actual earlier version and checks its exact bytes on both devices.

The editor uses the merged caret and save fixes, a compact formatting toolbar, and secondary View options. The desktop block handle appears on hover or keyboard focus. Touch devices can access it directly. Rendered blocks expose Edit source, and the block planner supplies move, transform, duplicate, and delete. The writing width persists per vault on the device. Properties can appear in Context, below the title, or be hidden. The add-property fields and actions wrap inside the panel.

`WEB_SPIKE_ONLY=block-controls node scripts/web_spike.mjs` checks HTML source edits at the original byte range, math cancellation, duplicating a block through the exact core contract, and persisted width and property placement in OPFS and IndexedDB. `web_shell.mjs --editor-screenshots` captures the note and surrounding workspace in `test-results/ui-c-editor`. Native block dragging, a full screen-reader pass, and visual checks of the remaining content states are pending.

## Chunk E evidence (December 12, 2026)

`WEB_SPIKE_ONLY=markdown-grid node scripts/web_spike.mjs` passed on OPFS and IndexedDB. It verifies cell selection, formula persistence and exact recalculation bytes, the full-screen grid remaining open, Markdown export bytes, and the inline right-click row action. `web_shell.mjs --grid-screenshots` captured 32 paired images in `test-results/ui-e-grid`, covering the Mathematics table at the four review sizes and both themes and densities. The browser embed suite passed after Full screen moved to a focus-trapping native dialog. Desktop and read-only grid interaction need the native gate.

## Chunk G evidence (December 12, 2026)

`WEB_SPIKE_ONLY=embedded-bases node scripts/web_spike.mjs` exercises view switching, filters, focus restoration, the unboxed presentation, the full-width standalone Base, and editing one property with exact byte checks across three files on OPFS and IndexedDB. The standalone Base and embed comparison captures are under `test-results/ui-g-bases`. The V9 phone note has no standalone embed comparison within its sample content, so the phone embed capture pairs the real embed with the V9 note surface.

## Chunk B evidence (December 12, 2026)

The shared Welcome screen uses the official Quiet Crystal mark, equal choices and reduced-motion behavior. Recent vaults retain reopen and remove or delete. Create keeps the profile settings and offers the shared starter plan. Join opens an empty local copy before showing real sync setup. New object opens the compact type picker and keeps the existing typed form and validation. New note can use an existing vault template and folder. Native external vaults still open read-only and use an explicit confirmation to allow or revoke editing. Browser and Android external folder access, browser LAN pairing, applying detected conventions is marked Planned where the host cannot do them. Template generation from an object type's fields writes `Templates/<Type>.md` through the shared core.

`web_welcome.mjs` covers the registry, seed files, isolation, duplicate refusal, template bytes, starter opt-out, and entry to server pairing. The native welcome and setup harnesses exercise persisted permissions and the empty destination for pairing, pending the native gate. The 64 Welcome and Create captures in `test-results/ui-b-welcome` compare both apps at all four requested sizes, themes and densities. Full pairing and native captures remain unverified locally.

## Preparation evidence (December 11)

See [QA](QA.md): 12 standalone rendering checks passed; Snowbox manifest, wikilink targets, JSON and canvas references were checked against the remote branch. This does not verify production capabilities, newly added isolated interaction states or native UI.

## Chunk A evidence (December 11, 2026)

- `test-results/ui-a-shell/` contains paired V9 and production web captures at 1440×900, 1280×720, 412×915 and 360×800, in Glacier Light and Dark and Comfortable and Compact density. Desktop-width captures show Quick access and a note with Context and the AI dock. Phone captures show Explorer and an open note. Content comes from Snowbox in the app and the V9 design fixture in the reference.
- `web_shell.mjs` checks stable Quick access geometry, tab keyboard navigation and focus, settings focus return, filtered search, empty/error feedback, pointer and keyboard resizing, device persistence, reduced motion and a narrowed viewport. Native title bar, Ctrl+click and a two-editor file drop with byte checks on both notes are covered by `desktop_window.mjs`. Native execution and physical mobile touch remain pending.

## Chunk I evidence (December 12, 2026)

Both hosts typechecked. Chromium passed the selected-range add, edit and delete on OPFS and IndexedDB with exact-byte assertions. `web_shell.mjs --comment-screenshots` wrote 32 images to `test-results/ui-i-comments`. The V9 fixture shows the empty Comments context on desktop and has no populated phone counterpart.

## Chunk D evidence (December 12, 2026)

The Snowbox Knowledge note exercises inline code, a nested callout and existing note embeds. The rendering harness also edits a folded callout and checks that every surrounding byte survives. The Mermaid harness checks the unboxed figure and the Planned visual editor entry. Chromium passed the focused rendering and embed scenarios on OPFS and IndexedDB, plus the standalone attachment and web embed suites. `web_shell.mjs --rendering-screenshots` wrote 32 paired images to `test-results/ui-d-rendering`. The reference note and the disposable Snowbox note have different sample content. Native rendering and physical touch remain in the branch gate and device checks.

## Sheet follow-up evidence (December 13, 2026)

The whole sheet and Base-edit surface (grid, cell patches, formula values, XLSX export, template generation and view-definition patches) now lives in `crates/pkm-sheets-web`,
shipped as `pkm_sheets.wasm` (since December 25 the tables are in `pkm_tables.wasm`) and fetched by `apps/web/src/core.ts` on the first
sheet read, cell edit, formula read, workbook export, template generation or view-definition edit. `pkm_web.wasm` keeps the same `pkm_sheet` and
grid API and the unchanged 570,000-byte Brotli cap; the new lazy module has its
own cap in `crates/pkm-syntax/harness/wasm-size.mjs`. Both modules have zero
WASM imports. Desktop still calls the same shared `pkm_core` functions through
Tauri, so neither host changed semantics.

Release measurements (the build desktop, `--profile wasm`, quality-11 Brotli):
`pkm_web.wasm` 2,474,420 raw / 568,272 Brotli (under the unchanged 570,000 cap);
`pkm_sheets_web.wasm` 298,159 raw / 99,128 Brotli (cap 104,000). `scripts/web_core_abi.mjs`,
`scripts/web_mermaid_abi.mjs` and the new `scripts/web_sheets_abi.mjs` check
the three modules' exports, formula values and XLSX bytes.

`scripts/desktop_window.mjs` adds a separate synthetic vault that checks all
four sheet features in the native window: a formula shown as its computed
value while the CSV keeps the formula text, an XLSX workbook written outside
the vault through the `PKM_TEST_SAVE_FILE` override (values and formulas in
the bytes), a `.base` view-definition edit that changes only the selected
YAML key byte-exactly, and a template generated from an object type's fields
through the shared core.

`web_shell.mjs --sheets-screenshots` captured 32 production/draft comparisons
in `test-results/ui-j-sheets/`: the sheet grid with formula results and the
Bases definition editor at 1440×900 and 412×915, in Glacier Light/Dark and
Comfortable/Compact (`*-formula-app.png`, `*-formula-v9.png`,
`*-definition-app.png`, `*-definition-v9.png`).

The production captures were compared with the V9 Grid and Bases draft pages
captured alongside them. No spacing, token, radius or overflow regression was
visible in either theme or density: the grid keeps its cell borders and thin
selection ring, and the definition form keeps the shared field, button and
panel tokens down to 412 px. Remaining differences are content or scope, not
design drift: the V9 Grid page is a full-screen table with different sample
data while the production capture is a CSV sheet in the note view; the V9 Bases
page shows a read-only table and has no definition editor counterpart.

Both gaps from that follow-up are closed. `groupOrder` still reports as an
unsupported *evaluation* key (the notice names it), but it is editable: the
definition form reads the saved value and plans a byte-exact, revision-checked
patch through the same core planner as the other view keys; ABI, browser and
native assertions confirm the other keys and views keep their bytes. On a
phone the Base toolbar is one row: view tabs scroll in place while the count,
save status and definition button sit behind the overflow button, which opens
below that row. `web_shell.mjs --sheets-gaps-screenshots` asserts one-row
geometry (child centre spread ≤ 2 px) and captures the toolbar, its open menu
and the definition form at 1440×900 and 412×915 in Glacier Light/Dark and
Comfortable/Compact under `test-results/ui-j-sheets-gaps/`. Physical touch is
still unexercised; the phone captures use an emulated 412×915 viewport.

## Hearth takeover evidence (December 13, 2026)

Branch `iris/hearth-ui` carries Codex branch `claude/hearth-ui` (`6db9b667`)
merged onto current `main`, with the three red CI jobs fixed without raising
any cap: the Hearth wasm entry points moved to the lazily loaded
`pkm-hearth-web` module (`pkm_hearth.wasm`, 177,788 raw / 54,561 Brotli bytes,
inside its 57,500-byte cap; `pkm_web.wasm` back to 566,732 Brotli under the
unchanged 570,000 cap), the missing safety docs went in with the move, and
the library tabs iteration uses `Array.from`. A template-autorun bug found
by the browser gate (plain-profile cards never autoran) is fixed in
`artifact-view.tsx` behind `hearth-autorun.ts` with a regression test.

`scripts/web_hearth.mjs --screenshots` exercised empty and populated Hearth,
anchored search geometry, import click-to-run, stale-source refusal,
keyboard resize and Undo, independent phone order, the session-only
read-only home and reload persistence on a synthetic vault. Captures live in
`test-results/hearth/` (not committed): `desktop-home-dark` and
`desktop-empty-dark` at 1440x900, `desktop-home-light-1280` at 1280x720,
`phone-home-light-412` and `phone-home-dark-412` at 412x915 plus
`phone-home-light-360`, `desktop-library-dark` and `desktop-edit-dark`.
Visually inspected: four running starter cards in a two-by-two grid with the
warm scoped canvas, centered empty state with the 88 px Flamefold mark,
single-column phone layout in both themes, and the library dialog with
Templates/My artifacts, Import HTML and Create with AI (built December 22,
shown once a model is set up).
Remaining: the full 01-20 pairing, density/zoom/touch/screen-reader matrix
and physical Android (see the gap list in `hearth.md`).

Data safety on a synthetic vault (`crates/pkm-vault-fs/tests/hearth_safety.rs`):
layout and card writes are revision-checked (stale revisions refuse and
write nothing), an artifact state append preserves every byte before the
state section, reading an external vault before editing consent creates no
`.frostflake/home` files, and removing a card from the layout leaves its
file and referenced notes byte-identical. The six-job CI gate result for
the exact final SHA is recorded in `docs/verification.md` and `plan.md`.

## Chunk J evidence (December 12, 2026)

The note surface is now a continuous page rather than a stack of padded rows: 15 px/1.7 body, one document rhythm, continuous paragraph flow, and a 28 px page title. The formatting toolbar is a sticky, grouped ribbon with dividers, pressed states, block-style and heading menus, a link/embed popover above the document, and an embed picker fed by the vault path list. The block handle moved to the leading margin; its source action moved into the menu, and drop prediction honours pointer position. Inline marks and inline code now write their Markdown delimiters through the planner.

Tables render row and column handles: dragging reorders, clicking opens a fixed structure menu for insert/remove, and the editing button row above the table is gone. The Grid layout now opens across the central panel with the same grouped ribbon language. Excalidraw and the graph fill their panel; image and image-embed corners persist a new width into the Markdown syntax.

Context cards use design-kit padding and show backlink snippets with the linked words marked, similar-note scores, and frontmatter tags under the title. Version history is a timeline with a reading pane and comparison disclosure. Quick access has ambient snowfall, the Bases sidebar shortcut is a single row, and `@` opens a note picker. Task creation offers dates, priority, recurrence and tags; Tasks and Bases boards accept drag-and-drop; Inbox has a capture composer. Sync hides Obsidian settings and trash unless the vault contains them. The app now opens the last vault and keeps the welcome screen behind Vault → Switch vault.

Static verification: `node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts` reports 307 passing; the desktop TypeScript program reports 0 diagnostics. A local HTML fixture rendered the table handles and fixed menu for visual inspection. The full six-job CI gate for this batch is still running at the time of writing; native desktop and browser screenshots, both themes and densities, and the live UI-LIVE walkthrough remain unverified.

## Bases redesign evidence (December 22, 2026)

The user approved the sketches on December 22 (view changes save at once with Undo, no pinboard, settings buttons kept quiet). `node scripts/web_bases.mjs` uses the app as a first-time user on a synthetic vault (CRLF notes, a base with comments, a plugin's setting and a map view) at 1440×900 in Glacier Light and Dark, 412×915 Light and 360×800 Dark, and saves screenshots in `test-results/bases/`. It checks that opening every view and panel writes nothing, that opening an editor moves no column and no row, exact bytes after each edit and after Undo, that Undo leaves a file changed elsewhere alone, and that phone targets are at least 44px high. This replaces the definition form and the pinboard described below; Compact density and 1280×720 have not been captured for the new views.

## Bases extended views evidence (December 14, 2026)

Bases now carry the Plainva-style view family in Frostflake's own rendering: **Board** (columns by the view's `groupBy`, drag-and-drop writes that property, manual `boardColumnOrder`), **Calendar** (month/week/day by `dateField`, opens on the nearest item's period), **Timeline** (bars by `dateField`/`endField`), **Gallery** (the native `cards` type with a `coverImage` cover) and **Pinboard** (pinned-first cards by `pinboardOrder`/`pinboardPinned`). List is a real table (header row plus aligned cell rows, boolean cells still editable in place) instead of a wrapping flex row. On disk the extended kinds keep a native Obsidian `type` and record the Frostflake render under a namespaced `frostflake:` block inside the view (`type: table` + `frostflake.render: board`, `type: cards` for Gallery); Plainva's shared `plainva.render` spelling is read for compatibility and never rewritten. The definition editor offers every kind with date/end/cover property selects, and switching back to a native kind removes only the hint block — every other key and view keeps its bytes (`crates/pkm-retrieval/tests/base_definition.rs`). The spike scenario exercises list/board/calendar/pinboard over the seeded vault; the six-job CI gate (check, web, desktop, windows, docker, supply-chain) is green on the exact head.

The sidebar split lands with it: Pinned and the Bases shortcut list sit in an anchored slot above the explorer tree, each with its own scroll region capped at 42dvh, so only the explorer content scrolls — never the whole column. On phones the anchored slot folds into the drawer sidebar as before.

## New notebook and import evidence (December 22, 2026)

The user approved the notebook choice from screenshots, with the choice that is not recommended made smaller. `node scripts/web_import.mjs --screenshots` goes through the import as a first-time user on a synthetic vault: choosing a folder and a ZIP, keeping the notes as they are, and turning them into objects with a rename, a split, a renamed property and a skipped type, then Back, import and opening the copy, whose bytes and links it checks. Every step was also looked at 1280×800 and 390×844 in Glacier Light and Dark in Comfortable density, with no sideways scrolling. Compact density and the desktop window have not been looked at by eye.

## Spacing evidence (December 22, 2026)

`node scripts/web_spacing_probe.mjs --shots DIR` walks 111 screens, menus and dialogs (notes, Explorer, Objects, Tasks, Daily, Inbox, Hearth, Graph with its panel, canvas, drawing, every settings page, and the writing column at full width) at 1440×900 (1920×1080 for full width) and 412×915, each in both densities. It fails when an icon stands off the line of its text or of the icon beside it, a checkbox stands off or against its label, a switch's knob or a segmented control has an uneven rim, controls in one bar differ in height, a day of the date strip is cut, or a screen is wider than its viewport. The build before the change fails on the note header's menu button (8–10px too high), checkboxes 2–4px from their labels, the graph's zoom buttons, and the graph's Customize button on a phone. The space inside the canvas (`canvas.css`) is not covered.

## Shell, menus, settings and Daily evidence (December 23, 2026)

`node scripts/web_shell_menus_probe.mjs --shots DIR` uses the app as a first-time user on synthetic vaults at 1280×800 and 412×915: both side panels frame by frame, "New" in the narrowest panel, every focus ring in a note, Daily, Tasks, Graph and Settings, dropdowns in both themes and as a sheet on the phone, both date forms, About, the menu of a text, link, image, table, file, folder, tab, field and empty place with every entry pressed, the day strip, the start and an object vault. `scripts/desktop_menus.mjs` checks Paste from the menu and the start in the real Linux window. Not tried on a real phone.

## Inbox, tasks and daily notes by the vault's own rules (December 23, 2026)

`node scripts/web_rules_probe.mjs --shots DIR` sets and uses the rules as a person does, in a folder notebook (desktop light, phone dark) and an object notebook (desktop dark, phone light) at 1440×900 and 390×844: the Inbox rule with its count and list, what a finished capture does, a new capture, the check, Convert to a task line, a task's own note, a note and an object, Append, Trash, the daily rule and the task tag. It takes 11 pictures of each, compares every note after each Undo, and checks that no screen scrolls sideways and no control covers another. Not tried on a real phone.

## Phone: open notes, caret, bullets and handles (December 24)

`node scripts/web_phone_touch.mjs --shots DIR` (add `--dark` for the dark theme) uses the phone at 412×915 with touch and a stand-in for the keyboard. It opens, switches and closes several notes, opens a pinned note three times, writes low in a note, in Source and in Daily, measures bullets, numbers and boxes against the first line beside them, and presses around the block handle. The home screen widget has no picture: it is drawn by Android, and `scripts/android_capture_test.sh` checks only its size and buttons. Screenshots: `docs/testing/android-phone-2026-12-24/`.

## Adding a device and joining (December 24, 2026)

`node scripts/web_sync_page_probe.mjs --shots DIR` draws all 86 views of Settings → Sync with made-up devices, codes and a made-up QR code, on a desktop (1160×900, light) and a phone (390×844, dark); `--swap-themes` draws them the other way round. It checks what each view says first, that nothing scrolls sideways, and that buttons on the phone are 44 px. Looked at in both themes: [the relay setting before a choice](../testing/pairing/relay-setting.webp), [desktop light](../testing/pairing/desktop-light.webp), [desktop dark](../testing/pairing/desktop-dark.webp), [phone light](../testing/pairing/phone-light.webp), [phone dark](../testing/pairing/phone-dark.webp), and the start screen on [desktop](../testing/pairing/start-desktop.webp) and [phone](../testing/pairing/start-phone.webp). The scan view uses Chromium's made-up camera.

## Hearth cards that follow an artifact (December 24, 2026)

`node scripts/web_hearth_follow_probe.mjs --shots DIR` uses a following card as a person does, at 1440×900 and on a phone, light and dark: waiting for Run, running, a refused call, a changed page that asks for more, stopped with the reason, the question before a note opens, an artifact that is gone, and choosing one. All 32 pictures were looked at. Kept: [asks for more](../testing/hearth-follow-2026-12-24/desktop-light-4-asks-more.png), [stopped](../testing/hearth-follow-2026-12-24/phone-dark-5-stopped.png), [choosing](../testing/hearth-follow-2026-12-24/phone-light-8-choose.png), [gone](../testing/hearth-follow-2026-12-24/desktop-dark-7-gone.png). Not tried on a real phone.

## Capture names (December 24, 2026)

`node scripts/web_capture_names_probe.mjs --shots DIR` captures the same words twice as a person does, then looks for a number in every place that names a note: Inbox, search, a link, backlinks, tabs, Recent and the graph; finds the file name in Explorer and the rename field; finishes both and takes one back to the byte; and changes a title while the note waits. Desktop 1440×900 and phone 412×915, light and dark. Looked at: [Inbox](../testing/capture-names-2026-12-24/desktop-light-1-inbox.png), [rename field](../testing/capture-names-2026-12-24/desktop-light-5-rename.png), [graph](../testing/capture-names-2026-12-24/desktop-light-6-graph.png), [links in dark](../testing/capture-names-2026-12-24/desktop-dark-3-link.png), [phone search](../testing/capture-names-2026-12-24/phone-light-2-search.png), [phone note in dark](../testing/capture-names-2026-12-24/phone-dark-3-link.png).

## Objects, Explorer and Inbox (December 25, 2026)

`SHOTS=DIR node scripts/web_objects_explorer_probe.mjs` uses the object list, Settings, galleries, "@", tasks, the Inbox and several files at once, desktop 1440×900 and phone 412×915, light and dark. Looked at and kept: [several files and their menu](../testing/objects-explorer-2026-12-25/desktop-light-explorer-picked-menu.png), [the same on a phone](../testing/objects-explorer-2026-12-25/phone-dark-explorer-picked.png), [gallery](../testing/objects-explorer-2026-12-25/desktop-dark-gallery-books.png), [gallery on a phone](../testing/objects-explorer-2026-12-25/phone-light-gallery-books.png), [ready-made types](../testing/objects-explorer-2026-12-25/desktop-light-ready-types.png), [Settings](../testing/objects-explorer-2026-12-25/desktop-dark-settings-types.png), [the @ menu](../testing/objects-explorer-2026-12-25/desktop-light-mentions.png), [Inbox menu](../testing/objects-explorer-2026-12-25/desktop-light-inbox-more.png), [New menu](../testing/objects-explorer-2026-12-25/desktop-light-new-menu.png), [task detail](../testing/objects-explorer-2026-12-25/phone-light-task-detail.png), [object list on a phone](../testing/objects-explorer-2026-12-25/phone-dark-object-order.png).

## Android widgets and their setup (January 2, 2027)

`scripts/android_widgets.sh APK OLDER_APK DIR` in the emulator, light and dark. Looked at: [setup](../testing/android-widgets-2027-01-02/setup.jpg), [tasks](../testing/android-widgets-2027-01-02/tasks.jpg), [notes](../testing/android-widgets-2027-01-02/notes.jpg), [sizes](../testing/android-widgets-2027-01-02/sizes.jpg), [light and dark](../testing/android-widgets-2027-01-02/light-dark.jpg).

## Phone menus and tasks widget (December 25, 2026)

`node scripts/web_phone_touch.mjs --shots DIR` (`--dark`) scrolls Turn into, the slash menu and All blocks with a finger at 412×915 and measures the slash menu against the toolbar and two keyboard heights. Looked at, in both themes: [slash menu](../testing/android-phone-2026-12-25/slash-menu-light.png), [All blocks](../testing/android-phone-2026-12-25/all-blocks-dark.png), the wider margin in notes, lists and Daily, and [the window a tap on the widget opens](../testing/android-phone-2026-12-25/widget-task-light.png). The native widget and the microphone button use the Glacier colors as Android resources and have not been seen on a screen.

## Graph as a map (December 25, 2026)

`node scripts/web_graph_look_probe.mjs --shots DIR` opens the graph on desktop 1440×900 and phone 412×915, light and dark: areas and group names, crossing and resting on notes, zoom, Fit, every choice in Customize. Looked at: [the map](../testing/graph-map-2026-12-25/desktop-light-vault.png), [pointing, light](../testing/graph-map-2026-12-25/desktop-light-rest.png) and [dark](../testing/graph-map-2026-12-25/desktop-dark-rest.png), [Customize](../testing/graph-map-2026-12-25/desktop-light-customize.png), [phone](../testing/graph-map-2026-12-25/phone-light-vault.png), [10,000 notes](../testing/graph-map-2026-12-25/large-desktop-near.png).

## Search index in Settings (December 24, 2026)

`node scripts/web_search_index_probe.mjs --shots DIR` draws Settings → Search with a made-up host at 1160×900 and 390×844, light and dark: the size, Rebuild, reading with a bar, a rebuild that fails, and no card where nothing is kept. It checks that nothing scrolls sideways, that Rebuild cannot be pressed twice, and its 44 px on the phone. Looked at in both themes. `desktop_welcome.mjs` opens the same card in the native Linux window, rebuilds the index and removes the vault.

## Welcome screen (December 25, 2026)

`node scripts/web_welcome.mjs` and `node scripts/web_import.mjs` drive the screen on desktop and phone, light and dark: the first run, the notebooks and their menu, deleting, the folder question and that it comes once, Snowbox and an earlier Guide, the arrow keys, and an import from Settings kept as is and turned into objects. Looked at: [desktop](../testing/welcome-2026-12-25/desktop-light-home.png), [desktop, dark](../testing/welcome-2026-12-25/desktop-dark-home.png), [first run](../testing/welcome-2026-12-25/desktop-light-first.png), [phone](../testing/welcome-2026-12-25/phone-light-home.png), [phone, first run](../testing/welcome-2026-12-25/phone-light-first.png), [folder question](../testing/welcome-2026-12-25/desktop-light-folder.png).

## Sync between devices in the browser (December 26, 2026)

`node scripts/web_mesh.mjs target/debug --shots DIR` joins from the start screen on desktop 1280×860 and phone 390×844 and from Settings, and takes each state in light and dark: joining, a relay link that is needed, confirming, a copy that was interrupted, synced, the relay away, this device removed. Looked at: [synced](../testing/web-mesh-2026-12-26/synced-light.png), [relay away](../testing/web-mesh-2026-12-26/offline-dark.png), [removed](../testing/web-mesh-2026-12-26/removed-light.png), [phone, light](../testing/web-mesh-2026-12-26/phone-settings-light.png) and [dark](../testing/web-mesh-2026-12-26/phone-settings-dark.png), [joining](../testing/web-mesh-2026-12-26/join-light.png), [interrupted](../testing/web-mesh-2026-12-26/interrupted-dark.png). Not checked: compact density and a physical phone.

## Canvas and graph (December 26, 2026)

`node scripts/web_canvas_graph_probe.mjs` drives picture cards, pasted pictures, group names, the dots, the buttons of embeds, web cards and the graph in a browser: mouse on desktop 1440×900, touch on the phone, light and dark. Each reported fault was reproduced on the build before the change. Looked at: [a drawing before](../testing/canvas-graph-2026-12-26/before-embed-drawing.png) and [after](../testing/canvas-graph-2026-12-26/embed-drawing.png), [the graph before](../testing/canvas-graph-2026-12-26/before-graph.png) and [after](../testing/canvas-graph-2026-12-26/graph.png), [a web card](../testing/canvas-graph-2026-12-26/web.png), [renaming a group](../testing/canvas-graph-2026-12-26/group-rename.png), [a pasted picture](../testing/canvas-graph-2026-12-26/picture-pasted.png), [the phone](../testing/canvas-graph-2026-12-26/phone.png).

## Covers, pictures, galleries and a tag's list (December 26, 2026)

`node scripts/web_object_media_probe.mjs` drives the cover and picture of a note and their window, galleries, the Files gallery, a tag's list and pinned notes on desktop 1440x900 and phone 412x915, light and dark, and saves a screenshot of each (`SHOTS=folder`). Looked at: all of them.

## Grid and editor (December 26, 2026)

`node scripts/web_grid_editor_probe.mjs` drives the formula helper, the row menu, footnotes and the annotations beside an open PDF in a browser: mouse and keyboard on desktop 1440×900, touch on the phone, light and dark. Looked at: [the list](../testing/grid-editor-2026-12-26/formula-list-phone-dark.png), [arguments](../testing/grid-editor-2026-12-26/formula-arguments.png), [on a phone](../testing/grid-editor-2026-12-26/formula-result-phone.png), [the row menu](../testing/grid-editor-2026-12-26/rows-menu.png), [a new footnote](../testing/grid-editor-2026-12-26/footnote-card.png), [the PDF panel](../testing/grid-editor-2026-12-26/pdf-place.png) and [on a phone](../testing/grid-editor-2026-12-26/pdf-panel-phone.png).

## PDF export, vault export and quick capture (December 26, 2026)

`node scripts/web_pdf_export_probe.mjs --scale 2` opens "Export to PDF…" on desktop 1440×900 and phone 412×915, light and dark, adds, moves and removes breaks and tries every option; `node scripts/desktop_export.mjs` does it in the Linux window. Looked at: [desktop, light](../testing/pdf-export-2026-12-26/desktop-light.png) and [dark](../testing/pdf-export-2026-12-26/desktop-dark.png), [a break on the phone](../testing/pdf-export-2026-12-26/phone-light-break.png), [the phone's options](../testing/pdf-export-2026-12-26/phone-dark-options.png), [the Linux window](../testing/pdf-export-2026-12-26/linux-window.png), the vault's ZIP on [desktop](../testing/pdf-export-2026-12-26/vault-desktop-light.png) and [phone](../testing/pdf-export-2026-12-26/vault-phone-dark.png), and [the vault list of Android's quick capture](../testing/pdf-export-2026-12-26/quick-capture-android.png), drawn by Robolectric, not a phone.

## Databases over many notes (December 26, 2026)

`node scripts/web_large_base_probe.mjs` opens a base over 1,500 notes on desktop 1440×900 and phone 390×844, light and dark: every view, the last row, finding, a bulk change of notes that are not on the screen with its Undo, and a note changed from outside. Looked at: [the end of a sorted table](../testing/large-databases-2026-12-26/desktop-light-table-end.png), [board](../testing/large-databases-2026-12-26/desktop-dark-board.png), [calendar](../testing/large-databases-2026-12-26/desktop-light-calendar.png), [timeline](../testing/large-databases-2026-12-26/desktop-dark-timeline.png), [every found note selected](../testing/large-databases-2026-12-26/desktop-light-all-selected.png), [table on a phone](../testing/large-databases-2026-12-26/phone-light-table.png), [calendar on a phone](../testing/large-databases-2026-12-26/phone-dark-calendar.png), [board on a phone](../testing/large-databases-2026-12-26/phone-light-board.png).

## Updates (December 29, 2026)

`node scripts/web_updates_look.mjs` shows the notice and eight states of Settings, About on desktop 1440×900 and phone 390×844, and checks that no text overflows and that the notice leaves the phone's bar and search field free. Looked at: the notice, [desktop light](../testing/updates-2026-12-29/notice-desktop-light.png), [desktop dark](../testing/updates-2026-12-29/notice-desktop-dark.png), [phone light](../testing/updates-2026-12-29/notice-phone-light.png), [phone dark](../testing/updates-2026-12-29/notice-phone-dark.png); Settings with a version that waits, [desktop light](../testing/updates-2026-12-29/settings-ready-desktop-light.png), [desktop dark](../testing/updates-2026-12-29/settings-ready-desktop-dark.png), [phone light](../testing/updates-2026-12-29/settings-ready-phone-light.png), [phone dark](../testing/updates-2026-12-29/settings-ready-phone-dark.png).

## Large canvases and HTML files (December 27, 2026)

`node scripts/web_canvas_speed_probe.mjs` and `node scripts/web_html_page_probe.mjs` drive a canvas of 300 cards and plain `.html` files on desktop 1440×900 and phone 412×915. Looked at: a canvas with crisp card edges, [light](../testing/hearth-canvas-html-2026-12-27/canvas-desktop-light.png), [dark](../testing/hearth-canvas-html-2026-12-27/canvas-desktop-dark.png), [phone, light](../testing/hearth-canvas-html-2026-12-27/canvas-phone-light.png) and [dark](../testing/hearth-canvas-html-2026-12-27/canvas-phone-dark.png); a page whose scripts wait, [desktop](../testing/hearth-canvas-html-2026-12-27/html-desktop-scripts-wait.png), [dark](../testing/hearth-canvas-html-2026-12-27/html-desktop-scripts-wait-dark.png), [phone](../testing/hearth-canvas-html-2026-12-27/html-phone-scripts-wait.png), and [running](../testing/hearth-canvas-html-2026-12-27/html-phone-runs.png). The HTML page was also opened in WebKitGTK: its look, a link in it, its scripts after the press.

## Objects and their pages (December 27, 2026)

`node scripts/web_object_pages_probe.mjs` drives an object notebook on desktop 1440×900 and phone 390×844, light and dark. Looked at: the top of a meeting, [desktop light](../testing/object-pages-2026-12-27/desktop-light-1-meeting.png), [dark](../testing/object-pages-2026-12-27/desktop-dark-1-meeting.png), [phone light](../testing/object-pages-2026-12-27/phone-light-1-meeting.png), [dark](../testing/object-pages-2026-12-27/phone-dark-1-meeting.png); Add property, [desktop light](../testing/object-pages-2026-12-27/desktop-light-3-add-property.png), [dark](../testing/object-pages-2026-12-27/desktop-dark-3-add-property.png), [phone light](../testing/object-pages-2026-12-27/phone-light-3-add-property.png), [dark](../testing/object-pages-2026-12-27/phone-dark-3-add-property.png); [a cover and a picture](../testing/object-pages-2026-12-27/desktop-light-4-cover-and-picture.png); [an empty type in its place](../testing/object-pages-2026-12-27/desktop-light-5-empty-type.png); [an unknown status](../testing/object-pages-2026-12-27/desktop-light-7-unknown-status.png); [Cards](../testing/object-pages-2026-12-27/desktop-light-8-cards.png) and [Gallery](../testing/object-pages-2026-12-27/desktop-light-9-gallery.png); [a gallery after Back on the phone](../testing/object-pages-2026-12-27/phone-dark-10-gallery-place.png).
## A phone that goes on where the PC is (December 27, 2026)

`node scripts/own_devices.mjs PKM_DESKTOP LOCAL_RELAY --shots DIR` takes the Linux window (960×700) and a phone (390×844), light and dark: whose device it is, the AI on the phone, a changed address, another search service, versions kept on the desktop, the same with the desktop off, the list of devices and removing one. Looked at: all of them ([pictures](../testing/own-devices-2026-12-27/)). The question after joining an older app comes from `web_sync_page_probe.mjs --shots DIR`, both shells and both themes.

### List headings, slash uploads and video (December 28, 2026)

Chromium, new local notebooks, 1440×900 and 412×915, light and dark.
Typed bullet, numbered and checkbox headings, continued lists, reopened the
note and followed a section link and embed. Exported a PDF and checked the
text. The editor polish probe covers CRLF, closing marks and two files of
the same name picked together. The phone camera option was exercised with
a supplied image. Chromium played and sought in synthetic MP4 (H.264/AAC),
MOV, MKV and WebM clips. Native camera and AppImage/Android playback still
need device checks.

### Large sound and video, pages and videos on a canvas (December 29, 2026)

The Linux app's window at 1280×900, light and dark: a board with two pages, two
videos, a group, a line and a card over a page at 50, 100, 200 and 400%, playing,
panned, with a card moved and resized. Pictures of the screen, before and after:
[canvas-pages-videos-2026-12-29](../testing/canvas-pages-videos-2026-12-29/). The players
and the board in Chromium at 1440×900 and 412×915 are as they were.

## Pages that use the vault (December 27, 2026)

`node scripts/web_vault_page_probe.mjs` uses a solar system of projects and tasks as a person does, desktop 1440×900 and phone 412×915: the question, a task completed, one dragged to another project with the mouse and with a finger, Undo, Settings and a refused page. Looked at: [the question](../testing/vault-pages-2026-12-27/phone-asks.png), [with the internet](../testing/vault-pages-2026-12-27/desktop-asks-internet.png), [desktop light](../testing/vault-pages-2026-12-27/desktop-light.png), [dark](../testing/vault-pages-2026-12-27/desktop-dark.png), [dragging](../testing/vault-pages-2026-12-27/desktop-drag.png), [phone](../testing/vault-pages-2026-12-27/phone-drag.png), [phone dark](../testing/vault-pages-2026-12-27/phone-dark.png), [moved, with Undo](../testing/vault-pages-2026-12-27/phone-moved.png), [Settings](../testing/vault-pages-2026-12-27/desktop-settings.png).

## Instant objects, variables and same names (December 29, 2026)

`node scripts/web_instant_objects_probe.mjs` drives an object notebook on desktop 1440×900 and 1280×720 and phone 412×915 and 360×800, light and dark. Looked at: a new recipe, the name of a new meeting, the list of variables, the formats of a date, the @ menu and quick open with one name twice, and a capture read as a person: [desktop light](../testing/instant-objects-2026-12-29/desktop-light.png), [dark](../testing/instant-objects-2026-12-29/desktop-dark.png), [phone light](../testing/instant-objects-2026-12-29/phone-light.png), [dark](../testing/instant-objects-2026-12-29/phone-dark.png). Not looked at: comfortable density, other themes, the Linux window and Android.

## Daily note and Timeline (December 29, 2026)

Looked at on desktop 1440×900 and phone 412×915, light and dark, in an object notebook and a plain folder, with a full day, tasks, a picture, a cover, an empty day and the change of the month: [editor](../testing/daily-2026-12-29/editor-desktop-light.png), [calendar](../testing/daily-2026-12-29/calendar-desktop.png), [Timeline, dark](../testing/daily-2026-12-29/timeline-desktop-dark.png), [in a folder](../testing/daily-2026-12-29/timeline-folder-light.png), [phone editor](../testing/daily-2026-12-29/editor-phone-light.png), [phone Timeline, dark](../testing/daily-2026-12-29/timeline-phone-dark.png). `node scripts/web_daily_probe.mjs` checks what they show.

## The landscape of Welcome and About (December 29, 2026)

`node scripts/web_scene_probe.mjs --shots DIR` opens 26 windows (desktop, wide, low, tall, phone upright and on its side, with and without notebooks, and About; light and dark): no mountain behind words, flakes from above the edge to the ground, only transform and opacity moving, still with the setting off, with reduced motion and while hidden, and the slower clock of the Linux app. Looked at: all of them, among them [desktop](../testing/scene-2026-12-29/welcome-desktop-light.png), [desktop, dark](../testing/scene-2026-12-29/welcome-desktop-dark.png), [phone](../testing/scene-2026-12-29/welcome-phone-light.png), [phone, dark](../testing/scene-2026-12-29/welcome-phone-dark.png), [tall](../testing/scene-2026-12-29/welcome-tall-light.png), [phone on its side](../testing/scene-2026-12-29/welcome-phone-side-dark.png), [About](../testing/scene-2026-12-29/about-desktop-light.png), [About, dark](../testing/scene-2026-12-29/about-desktop-dark.png), [About on a phone](../testing/scene-2026-12-29/about-phone-light.png). Not chosen: [the first draft of this peak](../testing/scene-2026-12-29/not-chosen-a-first-draft.png), [a frozen lake](../testing/scene-2026-12-29/not-chosen-b-frozen-lake.png), [a glacier valley](../testing/scene-2026-12-29/not-chosen-c-glacier-valley.png).

## Settings shared between your own devices (December 29, 2026)

`node scripts/own_devices.mjs PKM_DESKTOP LOCAL_RELAY --shots DIR` changes settings in the Linux window (960×700) and on a phone (390×844), with one and then two devices. Looked at: Appearance with the shared line and the switch, desktop [light](../testing/own-settings-2026-12-29/desktop-settings-shared-light.png) and [dark](../testing/own-settings-2026-12-29/desktop-settings-shared-dark.png), phone [light](../testing/own-settings-2026-12-29/phone-settings-shared-light.png) and [dark](../testing/own-settings-2026-12-29/phone-settings-shared-dark.png); a phone with its own settings, [light](../testing/own-settings-2026-12-29/phone-settings-own-light.png) and [dark](../testing/own-settings-2026-12-29/phone-settings-own-dark.png); [whose device it is](../testing/own-settings-2026-12-29/phone-whose-light.png), which names the settings.

## Private session (December 30, 2026)

`node scripts/web_private_session.mjs target/debug --shots DIR` (1280×860 and 390×844; the codes are masked). Looked at, as somebody who sees it for the first time: the code [light](../testing/private-session-2026-12-30/2-code-light.png) and [dark](../testing/private-session-2026-12-30/2-code-dark.png), the question on the device [light](../testing/private-session-2026-12-30/6-device-ask-light.png) and [dark](../testing/private-session-2026-12-30/6-device-ask-dark.png), the app with its bar [light](../testing/private-session-2026-12-30/7-open-light.png) and [dark](../testing/private-session-2026-12-30/7-open-dark.png), the list with End now [light](../testing/private-session-2026-12-30/8-device-list-light.png) and [dark](../testing/private-session-2026-12-30/8-device-list-dark.png), ending with unsaved changes [light](../testing/private-session-2026-12-30/11-end-unsent-light.png) and [dark](../testing/private-session-2026-12-30/11-end-unsent-dark.png), time up with unsaved changes [light](../testing/private-session-2026-12-30/14-expired-unsent-light.png) and [dark](../testing/private-session-2026-12-30/14-expired-unsent-dark.png), the limits [light](../testing/private-session-2026-12-30/16-limits-light.png) and [dark](../testing/private-session-2026-12-30/16-limits-dark.png), the way to an own server [light](../testing/private-session-2026-12-30/15-server-light.png) and [dark](../testing/private-session-2026-12-30/15-server-dark.png); on a phone the code [light](../testing/private-session-2026-12-30/phone-2-code-light.png) and [dark](../testing/private-session-2026-12-30/phone-2-code-dark.png), the question [light](../testing/private-session-2026-12-30/phone-4-ask-light.png) and [dark](../testing/private-session-2026-12-30/phone-4-ask-dark.png), the app [light](../testing/private-session-2026-12-30/phone-6-open-light.png) and [dark](../testing/private-session-2026-12-30/phone-6-open-dark.png), the list [light](../testing/private-session-2026-12-30/phone-7-list-light.png) and [dark](../testing/private-session-2026-12-30/phone-7-list-dark.png), no connection [light](../testing/private-session-2026-12-30/phone-8-unsent-light.png) and [dark](../testing/private-session-2026-12-30/phone-8-unsent-dark.png) and the end [light](../testing/private-session-2026-12-30/phone-9-end-light.png) and [dark](../testing/private-session-2026-12-30/phone-9-end-dark.png). Changed after looking: a clash of "Saved." and "Not saved", a broken checkbox row, the unstyled page for an own server, an import that could not work there. On the phone every button is at least 44 px high and nothing scrolls sideways. The states in Settings → Sync are also in `web_sync_page_probe.mjs`. Not looked at: a real phone, Firefox and Safari.

## Movements and their recorder (December 31, 2026)

Pictures of movements held on their way, desktop (1300×800, 1010×700) and phone (390×844), light and dark: panels, folds, an interrupted panel, a base's filter, a phone's sheet, the edges of the panels and of the AI dock. Looked at, as somebody who sees it for the first time: a panel [light](../testing/movements-2026-12-31/panel-on-its-way-light.png) and [dark](../testing/movements-2026-12-31/panel-on-its-way-dark.png), [a sheet](../testing/movements-2026-12-31/sheet-on-its-way-phone-light.png), [the AI dock](../testing/movements-2026-12-31/ai-dock-in-the-hand-dark.png); the recorder on the [desktop](../testing/movements-2026-12-31/recorder-desktop-light.png) and [phone](../testing/movements-2026-12-31/recorder-phone-dark.png), [while it runs](../testing/movements-2026-12-31/recorder-running-phone-dark.png) and [when it is ready](../testing/movements-2026-12-31/recorder-ready-desktop-light.png). On the phone its bar first lay over the way through the app and could not be pressed over Settings; it is at the top now, and inside an open dialog.

## Recording sound (January 1, 2027)

`web_recording_probe.mjs` and `desktop_recording.mjs` with `FROSTFLAKE_TEST_EVIDENCE=DIR` (1280×800 and 390×844; the Linux window 960×700). Looked at, as somebody who sees it for the first time: the bar on a desktop [light](../testing/recording-2027-01-01/note-desktop-light-recording.png), in the [Linux app](../testing/recording-2027-01-01/linux-app-recording.png) and on a phone [light](../testing/recording-2027-01-01/note-phone-light-recording.png) and [dark](../testing/recording-2027-01-01/note-phone-dark-recording.png); the phone's [+ menu](../testing/recording-2027-01-01/note-phone-light-menu.png) and [New](../testing/recording-2027-01-01/new-menu-menu.png); the player in the note on a [phone](../testing/recording-2027-01-01/note-phone-dark-note.png) and its menu [dark](../testing/recording-2027-01-01/note-desktop-dark-player-menu.png); quick capture on a [desktop](../testing/recording-2027-01-01/capture-desktop-recording.png) and a [phone](../testing/recording-2027-01-01/capture-phone-recording.png); a recording [that was cut off](../testing/recording-2027-01-01/crash-left.png), [no microphone](../testing/recording-2027-01-01/linux-app-no-microphone.png) and [one that is not allowed](../testing/recording-2027-01-01/refused-said.png). Fixed after looking: the bar put its last button on a second line, and an empty notice stood under a recording that was in its place. The native screen of quick capture on Android was not seen. On the Android emulator: [the question](../testing/recording-2027-01-01/android-asked.png) and [the bar](../testing/recording-2027-01-01/android-recording.png). The Inbox: [an item made by its microphone button](../testing/recording-2027-01-01/inbox-desktop-item.png) and [recording there on a phone](../testing/recording-2027-01-01/inbox-phone-recording.png). The bar stays while somebody goes elsewhere: [Tasks](../testing/recording-2027-01-01/everywhere-desktop-tasks.png), [a note on a phone](../testing/recording-2027-01-01/everywhere-phone-start.png).

## Sync while the app is closed (January 1, 2027)

`node scripts/web_sync_page_probe.mjs --shots DIR`, and `--swap-themes` for the other theme (390×844). The card is in the Android app only, under Settings → Sync → Mesh sync, so a desktop has no view of it. Looked at, as somebody who sees it for the first time: off ([light](../testing/background-sync-2027-01-01/card-off-light.png), [dark](../testing/background-sync-2027-01-01/card-off-dark.png)), on ([light](../testing/background-sync-2027-01-01/card-on-light.png), [dark](../testing/background-sync-2027-01-01/card-on-dark.png)) and paused in the notification ([light](../testing/background-sync-2027-01-01/card-paused-light.png), [dark](../testing/background-sync-2027-01-01/card-paused-dark.png)). It is made of the cards, rows and switches the settings have.

In the Android emulator: the settings in [light](../testing/background-sync-2027-01-01/settings-on-light.png) and [dark](../testing/background-sync-2027-01-01/settings-on-dark.png), and the [notification](../testing/background-sync-2027-01-01/notification.png).

## Links (January 1, 2027)

`node scripts/web_private_session.mjs target/debug --only link,linkwho,linkwrite,linkphone --shots DIR` (1280×860 and 412×915). Looked at, as somebody who sees it for the first time: the dialog [light](../testing/links-2027-01-01/2-dialog-light.png) and [dark](../testing/links-2027-01-01/2-dialog-dark.png), the warning [light](../testing/links-2027-01-01/4-anybody-light.png) and [dark](../testing/links-2027-01-01/4-anybody-dark.png), the guest's note [light](../testing/links-2027-01-01/5-open-light.png) and [dark](../testing/links-2027-01-01/5-open-dark.png), the list [light](../testing/links-2027-01-01/6-list-light.png) and [dark](../testing/links-2027-01-01/6-list-dark.png), the question [light](../testing/links-2027-01-01/11-ask-light.png) and [dark](../testing/links-2027-01-01/11-ask-dark.png), nobody there [light](../testing/links-2027-01-01/13-away-light.png) and [dark](../testing/links-2027-01-01/13-away-dark.png), two versions of one place [light](../testing/links-2027-01-01/15-differs-light.png) and [dark](../testing/links-2027-01-01/15-differs-dark.png); on a phone the dialog [light](../testing/links-2027-01-01/phone-3-dialog-light.png) and [dark](../testing/links-2027-01-01/phone-3-dialog-dark.png), the question [light](../testing/links-2027-01-01/phone-6-ask-light.png) and [dark](../testing/links-2027-01-01/phone-6-ask-dark.png) and the list [light](../testing/links-2027-01-01/phone-8-list-light.png) and [dark](../testing/links-2027-01-01/phone-8-list-dark.png). Found and fixed: on a phone the dialog was wider than the screen, and the question lay over the bar at the bottom; the check now measures both.
