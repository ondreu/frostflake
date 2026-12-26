# Feature parity matrix

Checked against the code and the scenario scripts on `iris/parity-matrix`
(based on origin/main `b18b648e8a`), not against the design docs. Every cell
says what is actually there today: **yes**, **partial** (names what is
missing), or **no**/**n/a** (why it cannot apply). "partial" and "no" both
count as not working for that platform.

Rows owned by other tasks are left out entirely: daily notes and inbox,
attachments, tasks, history and conflicts, templates, and objects appear
below only where a shared-core surface already exposes them to another
platform (for example the MCP tool that mirrors a UI view); their own
depth is tracked in those tasks, not here.

Platforms: **Desktop** = the Tauri app on Linux/Windows (the same code
cross-builds; the Android build reuses it), **Web (Chromium)** and
**Web (Firefox/Safari)** = `apps/web` in a browser, **Phone (Android)** =
the Tauri Android build with the phone shell, **MCP** = `pkm-mcp` tools.
"Web" without a suffix means the full local-first app (OPFS or IndexedDB
vault in the browser); the no-trace server mode is a row of its own.

How to read the counts in the report: each row below is one user-facing
feature. Partial cells count as not working for that platform.

## The matrix

| Feature | Desktop | Web (Chromium) | Web (Firefox/Safari) | Phone (Android) | MCP |
| --- | --- | --- | --- | --- | --- |
| Notes: create, read, edit (rich editor) | yes | yes | yes | yes | yes (`read_note`, `edit_note`, `apply_batch`, `create_note`) |
| Source view (raw Markdown) | yes | yes | yes | yes | yes (source is the API) |
| Editor: formatting toolbar, slash menu, block handles (move/duplicate/delete/transform) | yes | yes | yes | partial: toolbar and slash menu yes; block drag is pointer-based and touch is unverified on a device | n/a: edits are byte patches, there is no editor |
| Editor: undo/redo of saved edits | yes | yes | yes | yes (same shared editor) | n/a: `undo_batch` covers batch writes |
| Editor: paste images/files, drop files into a note | yes (native paths) | yes (browser File objects) | yes (same web code, unverified in Safari) | partial: paste works in the WebView; dropping system files has no path source on Android | n/a: no binary import tool (see Import) |
| Frontmatter as typed properties (add/edit/remove, byte patches) | yes | yes | yes | yes | yes (`set_frontmatter` in batches; kinds enforced against `.frostflake/types.json`) |
| Artifact vault API: manifest scopes for daily-note properties and one keyed CSV attachment (read, typed property/row writes, revision checks, undo, revoke) | yes (same shared Tauri host) | yes (OPFS and IndexedDB) | yes (same web code; Chromium verified) | yes (same Tauri host as desktop) | n/a: MCP clients use their own folder-scoped tool permissions, not artifact grants |
| Wikilinks, Markdown links, embeds, heading/block anchors | yes | yes | yes | yes | yes (resolved outgoing links and backlink context in `read_note`) |
| Move/rename a note with link updates; delete with broken-link report | yes for delete (note menu + explorer row, Undo, Trash view); rename/move controls still absent from the UI | yes for delete (same shared UI over OPFS/IndexedDB/picked folders) | yes for delete (same shared UI) | yes for delete (same Tauri host; phone Trash panel) | yes (`preview_batch` move with `link_updates`, `delete_note` with `dry_run` + `trash_path`, `list_trash`, `restore_from_trash`, `delete_forever`) |
| Templates: Knap slice-1 engine (interpolation, pipes, `??`, `if`, `set`) in object and note templates, byte-identical | yes | yes (lazy `pkm_template.wasm` and `pkm_workflows.wasm`) | yes | yes (shared Tauri host) | yes (`create_from_template`, `insert_template`) |
| Daily notes: open/create today, folder/format/template settings, carry-over, outliner | yes | yes | yes | yes (Daily dock panel) | yes (`daily_note`, `list_daily_notes`) |
| Inbox (captures): list, process (flag/replace/move), badge count | yes | yes | yes | yes (Inbox dock panel with badge) | partial: `capture` writes a capture; processing (flag/replace/move) is UI-only |
| Tasks: vault-wide list, board/matrix, due dates, priorities, edit status/fields, task query blocks | yes | yes | yes | partial: List view only; Board and Matrix need a workspace-width screen | yes (`list_tasks`, `query_tasks`, `complete_task`, `add_task`, `task_filter`) |
| Tags: nested tree with counts, filter notes by tag, rename a tag subtree (preview + apply) | yes | yes | yes | yes (same explorer) | yes (`list_tags`, `rename_tag` with `dry_run`; `list_notes`/`search` tag filters) |
| Pinned notes: pin/unpin/reorder, shown in the sidebar | yes | yes | yes | partial: pinned section shows only when pins exist; pinning from a note works | yes (`list_pinned`, `pin_note`, `unpin_note`) |
| Hearth cards that follow an artifact: new versions, waiting when a change asks for more, why a card stopped | yes | yes | yes | yes | partial: adds, links and lists them; what runs and a trial run exist only in the app's window |
| Assistant: one set of help texts, unknown arguments refused, CSV formulas with values after an edit | yes | yes | yes | yes | yes (`help`); a Mermaid block is drawn before it is offered only in the app |
| One search on Hearth, in the switcher, on the phone and in Deep search: names, headings, text, `#tag`, `key:value`, marked passage, opens at the place; recent notes | yes | yes | yes | yes | n/a: agents use `search`/`list_notes` |
| Command palette (`/` commands in the switcher, Ctrl/Cmd+K) | partial: commands are New note/object and jumping to Search/AI only | partial: same | partial: same | partial: same shared switcher, no hardware keys | n/a |
| Search with citations for agents (BM25), filters (folder/tag/type/property/dates), paging | yes | yes (BM25 in WASM) | yes (Firefox verified; Safari/WebKit verified for spike+sync, full suite runs in Chromium CI) | yes (same Tauri host; BM25 fallback when no model) | yes (`search` with `mode`, filters, `next_cursor`) |
| Search by meaning with the local embedding model | yes: offered once (24 MB), checked by SHA-256, removable in Settings | yes: the same (43 MB with its runtime), kept in the browser; not in a web session on another's computer | yes: same code as Chromium; not run there with the real model | yes (same host as desktop; not tried on a phone) | yes when the model is on the disk (`mode: hybrid`); BM25 fallback named in `ranking` |
| Similar notes (TF-IDF neighbour pairs) | yes (Context panel + graph edges) | yes | yes | yes (Context panel in the note view) | yes (`similar_pairs`; per-note neighbours via `search` hybrid are model-dependent) |
| Graph view: whole vault, local graph, depth, ghost nodes, scope, pan/zoom | yes | yes | yes | yes (full-screen graph) | yes (`graph` tool: nodes, directed edges with block context, `total`; center/depth/ghosts/limit) |
| Backlinks pane (inbound/outbound links of the open note, with context) | yes (Context panel) | yes | yes | yes (Context in the note) | yes (`read_note` with `include_backlinks`) |
| Canvas (JSON Canvas): view, edit cards/groups, keyboard movement, fit/zoom | yes | yes | yes | yes (touch unverified on a device) | yes (`edit_canvas_card`, `change_canvas`) |
| Drawings (Excalidraw): create, open, edit, save conflict recovery | yes | yes | yes | yes (drawing editor in the phone shell; touch unverified) | yes (`read_drawing`, `create_drawing`, `edit_drawing`) |
| Mermaid: render diagrams in notes, edit the fence source | yes | yes | yes | yes | yes (`read_mermaid`, `edit_mermaid`) |
| Mermaid: visual diagram editor | partial: flowchart only; other diagram kinds open the source unchanged with a notice | partial: same | partial: same | partial: same | n/a: agents edit through `edit_mermaid` operations |
| Sheets: CSV grid, cell and row edits as byte patches, formulas shown as values | yes | yes | yes | yes (grid in the phone shell) | yes (`read_sheet`, `set_cell`, `read_csv_block`, `edit_csv_block`) |
| Markdown tables: full-screen grid, structural edits, sort, alignment, conversion to CSV | yes | yes | yes | yes | yes (`edit_table`, `convert_table_to_csv`; no Markdown formulas) |
| Bases (`.base`): tables/lists/cards over frontmatter, filters, sort, grouping, cell edits, view-definition editing | partial: `groupOrder` and `summaries` are reported unsupported and not applied; unknown fields are kept but not evaluated | partial: same evaluator | partial: same | partial: same | partial: same evaluator (`query_base` reports `unsupported`); `if()` is lazy, `this.file.*` works |
| Comments (Obsidian `%%` comments): select text, add/edit/delete, jump | yes | yes | yes | yes (Comments in the note) | yes (`list_comments`, `add_comment`, `edit_comment`, `remove_comment`) |
| Local snapshots before every write: browse, diff, restore, recover deleted files | yes: private store outside every vault, hooked on core writes, sync apply and scan-detected external changes; one timeline per note, diff and revision-checked restore in the shared UI | yes (web store over OPFS or IndexedDB wrapping host and sync writes; one timeline and Recently deleted in the shared UI; no WASM growth) | yes: same web code | yes: Android opens the same Tauri host code, so the private store and shared UI apply | yes (`list_versions`, `read_version`, `restore_version`, `recently_deleted`; read scopes hide out-of-scope paths and `restore_version` needs write access) |
| Version history per note: list, compare, restore as a new version | yes: one timeline merges local snapshots with retained sync versions, labels the source, diffs against the note and restores by revision-checked edit (also snapshotted) | yes: same shared timeline, with local snapshots from OPFS/IndexedDB even without sync | yes: same as Chromium | yes: same shared panel on the Tauri host | yes (`list_versions`, `read_version`, `restore_version`; restoring is an ordinary revision-checked write) |
| Conflicts: legacy conflict copies (compare, keep note/copy, open both) | yes | yes | yes | yes | partial: `list_sync_conflicts` lists copies; resolving a copy is human-gated in the UI, no MCP resolve tool for copies |
| Conflicts: pending conflicts (compare both sides, keep shown/other/both) | yes when syncing | yes when syncing to a server | yes: same | yes when syncing | yes (`list_pending_conflicts`, `resolve_pending_conflict`) |
| Kept-simple conflict resolver: banner while pending, preserved working copy, base/mine/theirs compare, Adopt / Keep both / Discard / Later | yes (same shared banner in the note view) | yes | yes (desktop code on Android; touch unverified) | yes (shared note view, phone tabs) | propose only (`propose_conflict_exit`, read-only); the user confirms before an exit is applied |
| Sync server (self-hosted): pairing, encrypted sync, device list, revocation | yes | yes | yes | partial: server sync works; approval flows need the desktop/phone partner as in the design | yes (`sync_status`, `confirm_sync_restore`, `restore_kit`; pairing itself is CLI/UI, not MCP) |
| Local (serverless mesh) sync: LAN discovery, pairing by code, device approval/removal | yes | partial: joins a group by QR or code and syncs live through a relay while its tab is open; creating a group and adding devices stay in the apps, no LAN | partial: same as Chromium | yes (mesh setup in the phone build; physical-device run pending) | yes (`--mesh` mode, `sync_status` mode mesh; pairing stays in the `pkm-mesh` CLI) |
| Recovery kit: create/save (24 words, optional passphrase), restore access, challenge check | yes | yes (server setup flow; kit file download) | yes: same web flow | yes (same sync setup UI) | partial: `restore_kit` restores existing words and returns only a public fingerprint; creating a kit is UI/CLI |
| Write recovery (interrupted writes): displaced/proposed review, acknowledge, prune | yes (recovery panel; `linux_exchange` displaced files in the note folder) | n/a: browser writes are transactional in OPFS/IndexedDB; there is no byte-range write path to recover | n/a: same | n/a: Android writes go through the same Tauri staging as desktop; the review panel is desktop-only UI | yes when recovery state is configured (`list_recoveries`, `read_recovery`, `acknowledge_recovery`, `prune_recovery`) |
| Batch writes with journal: preview, apply, replay after a crash, undo, explain | partial: desktop applies batches from its panels; replay/undo/explain are MCP-only surfaces | partial: web batches ride the same core in WASM for move/tag-rename; no batch journal UI | partial: same | partial: same | yes (`preview_batch`, `apply_batch`, `undo_batch`, `explain_change`, `changes_since`) |
| Import: paste/drop files into a note or the explorer; new binary files | yes (system paths, never overwriting, unique names) | yes (File objects; folder and unique name chosen by the core) | yes: same web code | partial: paste works; system file drops and share-intent files are text-only (`save_shared_text`); binary share is not wired | partial: agents cannot import binary files; `create_note`/`capture` are text-only and `edit_note` refuses binary |
| Attachments: view images/PDF/text, open externally, fullscreen | yes | yes (image conversion where the browser cannot decode; external open downloads) | partial: WebKit cannot decode some formats the desktop converts (`convertImage` is a no-op in the browser) | yes (Android intent for external open) | n/a: agents reference paths in notes; there is no attachment read tool |
| Settings: appearance (theme, accent, density, text sizes), editor, inbox, daily, tasks, objects, sync, vault, artifacts | yes | yes | yes | yes (nested phone settings pages) | n/a: device settings are not vault data; vault-side settings (`.frostflake/tasks.json`, daily settings, types) are read by the core |
| Encryption at rest: Settings → Vault state and a one-time warning when not encrypted | yes: Linux reports dm-crypt/LUKS and fscrypt from mountinfo/sysfs, or says not encrypted; Windows/macOS report unknown | yes for the line: browser-profile explanation, never a claim about the disk | yes: same web explanation | yes: Android file-based encryption reported from the platform default | partial: `vault_access` returns `at_rest` with state, method and reason; no separate status tool |
| Vault switching: recent vaults, switch, forget (delete on mobile) | yes | yes (browser vaults + picked folders) | partial: picked-folder vaults need the File System Access API (Chromium); Firefox/Safari fall back to browser-storage vaults | yes (app-storage vaults; forget deletes the folder) | n/a: one vault per process (`--read-scope`/`--write-scope` folders) |
| External vaults: open an existing folder read-only, confirm editing in place | yes (native picker; read-only until confirmed) | partial: Chromium opens a picked folder in place (read-only until confirmed); Firefox/Safari have no folder picker and say so | partial: picker unavailable (see Chromium cell) | partial: no SAF picker yet, the welcome screen hides "Open a folder" | yes: a path is a path (`Vault::open` on any folder, scopes limit it) |
| Web server mode (no-trace session from the sync server) | n/a: desktop is a durable device, not an ephemeral session | yes (memory-only store, session device, attachments on open) | yes (Firefox/WebKit verified December 9; real Safari unverified) | n/a: the phone app is a durable device | n/a: server mode is a browser session, not an MCP surface |
| Share into the app (Android share intent, text) | n/a: share target is Android-only | n/a: browsers have no share target into the app | n/a: same | yes (text becomes a note at the vault root and opens) | n/a |

## Where Frostflake falls short of daily Obsidian use

Compared with what an Obsidian user reaches for every day. Effort is the
size of the missing piece, not of the whole feature where one exists.

| Gap | Today | Effort |
| --- | --- | --- |
| Rename / move / delete a note from the UI | The core, both hosts and MCP can do it (`renameNote`, `deleteNote`, `moveNote`, planned broken links), but no button or menu in the explorer, tabs or note header calls them — except the artifact undo path. The single most-used file operation has no UI. | S |
| Keyboard shortcuts list | No shortcuts reference anywhere in Settings; the only documented keys are Ctrl/Cmd+K, undo/redo and editor keys in tooltips. | S |
| Command palette breadth | The switcher's commands are New note/object and jumps to Search/AI. Obsidian's palette runs every command (open settings, toggle views, insert template, daily note, graph…). Daily, Tasks, Inbox, Graph and History are reachable only by sidebar buttons. | S |
| Outline pane (headings of the open note) | No headings list for the open note; long notes are navigated by scrolling or the quick switcher's body hits. Link anchors to headings work, there is just no pane. | S |
| File recovery for deleted notes | Closed on `iris/trash`: deleting moves the note to `.trash/<its path>` (numbered on repeats) with a `.trash-meta/` sidecar, on every platform including local-only vaults. Restore returns it byte-identical (numbered when the original path is taken); delete forever is confirmation-gated. Links break on delete as before and resolve again on restore. | — |
| Find & replace in the open note | No in-note find bar at all; Deep search searches the vault, not the open note. | M |
| Drag and drop of links/files | Tabs drag between positions and files drop into the explorer/editor, but there is no dragging a note row onto a note to insert a link, and no internal drag of files between folders. | M |
| Workspace layout saving (split panes, saved layouts) | Tabs, panel widths and a second "beside" editor exist and persist per device; there are no split panes to arrange and no named layouts to restore. | M |
| Quick switcher: aliases | Names, headings, text, tags and properties are found, so an alias is found as a property value; a match on it does not rank like a name. | S |
| Backlinks pane richness | The Context panel lists backlinks/outgoing/similar with one block of context. Obsidian shows every mention with collapse/search inside the pane. | M |
| Settings search | Settings sections are browsable; there is no "type to find the setting". | M |
| Daily notes: previous/next day keys, calendar picker | Today button and day stepping in the Daily view exist; no calendar widget and no keyboard day navigation. | S |
| Graph: semantic edges and link suggestions in the view | The graph shows explicit links; semantic neighbours live in the Context panel (`similar`), not as toggleable graph edges, and accepting a suggestion does not exist in the view. | L |
| Editor: tables without the full-screen grid | Markdown tables edit in the full-screen grid; inline table editing in the flow of text is missing. | L |
| Templates UI (pick a template when creating a note, daily template picker) | Creation accepts a template path in the core; the picker UI and the daily-template setting field are thin. Owned by the templates task; a row, not a gap closed here. | M |
| Objects UI polish (type management screens) | Object creation and the types file exist; managing types beyond the JSON-backed panel is thin. Owned by the objects task; a row, not a gap closed here. | M |
| i18n catalogue | Strings go through `t()` with English defaults, but there is no locale catalogue yet; other languages are not shipped. | L |

Notes on the matrix rows that look surprising:

- **Version history on web** works through the sync WASM (`listNoteVersions`/
  `readNoteVersion` in `crates/pkm-sync-web`); the restore button in the UI
  writes the old source back through the ordinary revision-checked edit,
  which needs no new host method. A local-only browser vault has no server
  history and shows the empty state.
- **Search by meaning on web** runs the desktop's model in a worker
  (`pkm-embed-web`). It reads notes slower than the desktop: a vault of
  thousands of notes takes many minutes in the background after the download.
- **External vaults on web** need `showDirectoryPicker` (Chromium): the
  handle stays in the browser, nothing is copied, and the folder opens
  read-only until editing is confirmed. Firefox/Safari get the plain
  message instead of a dead button.
- **Phone file drops**: Android gives the WebView no system paths, so
  `importPaths` (desktop-only) is absent on mobile; paste and the share
  intent (text) are the ways files and text get in.

## Gaps closed on this branch

- **MCP graph tool (cheapest shared-core gap).** The desktop, web and phone
  graph views all draw on the shared `Vault::graph` / `pkm_retrieval::graph`
  evaluator, but `pkm-mcp` exposed no graph tool, so an agent could not ask
  for the vault graph that every app shows. This branch adds a read-only
  `graph` tool over that same evaluator (center/depth/ghosts/limit, nodes
  with ghost flags and degrees, directed edges with block context, and
  `total` before limiting), covered by a Rust unit test and by
  `scripts/smoke_mcp.py`. The smoke fixture note links to an unresolved
  `[[Research]]`, so the correct smoke expectation is two nodes (the note
  plus the ghost) and one edge, not an empty graph.
