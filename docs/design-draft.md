# Design doc: all-in-one PKM in Rust

Version 0.1 · draft · intended for the author and the implementation agent. Markers: ✅ decided · ❓ open (the author decides) · 🔬 spike (validate with a prototype before committing). Working product name: TBD.

## 1. Goal

One application for notes, PKM, and tasks on all platforms (Windows, macOS, Linux, iOS, Android, web). Everything native, no plugins. Opinionated defaults, Rust speed, deep AI integration. Partial Obsidian compatibility: the vault can be opened in Obsidian without breaking anything.

Non-goals in v1: plugin system, real-time multi-user collaboration, full parity with Obsidian plugins (Dataview, Templater), a custom note format, a third-party hosted service.

## 2. Principles

1. Files are the truth. The index, cache, and embeddings are derived and can be deleted at any time.
2. Lossless round-trip: anything the app does not understand is preserved byte for byte. Untouched blocks are never reformatted.
3. Obsidian-flavored Markdown is the primary format. HTML is a fallback (render, do not write).
4. One core, one command registry (SolidCraft pattern): GUI, ribbon, command palette, CLI, MCP, and HTTP API all run the same commands.
5. Single writer: all vault writes go through the core (atomic, validated, with a git commit). Applies to both the GUI and the agent.
6. Native features instead of plugins, few settings, sensible defaults.
7. Data loss is the worst bug. Every format change has golden and round-trip tests.
8. AI is a first-class citizen, but it never has more rights than the user allows.
9. Offline-first. The network is optional.

## 3. Architecture

Cargo workspace:

- `core`: vault, model, index, command registry
- `md`: Obsidian-flavored Markdown parser with source-range mapping
- `tasks`, `tables` (formulas), `canvas` (JSON Canvas), `bases`, `graph`
- `search`: BM25 + vectors
- `history`: git
- `sync` (protocol, client) and `server` (axum)
- `ai`: providers, RAG, tools
- `cli`, `mcp`
- `app`: UI shell

Layers: UI (desktop, mobile, web) → commands → core. The core compiles natively (desktop, mobile) and to WASM (web). Mobile apps call the core through Tauri or FFI.

## 4. UI stack ❓ OPEN-1 🔬

Problem: SolidCraft is built with egui and wgpu, but CAD does not have a rich text editor. For a note-taking app, the hardest parts are the WYSIWYG editor, IME (Czech), mobile keyboards and text selection, accessibility, and Excalidraw (it is a React component).

Recommendation: hybrid. Rust core + webview UI (Tauri 2 for desktop and mobile, the same frontend as the web). The “Craft” feel: a custom design system, a fast core, and GPU/canvas rendering where it makes sense (wiki graph, RAG graph, canvas).

Spike (max 2 weeks, before the rest): WYSIWYG editor (ProseMirror, e.g. Tiptap) with wikilinks, inline tasks, and a table in Tauri on desktop, Android, and iOS. Criteria: byte-faithful Markdown round-trip, typing with diacritics without lag, touch text selection, a 50,000-word note without stalling, the core in WASM in the browser. Fallback if it fails: Dioxus (webview) with the same core. Consider a pure-Rust UI only for graph views.

## 5. Editor ✅

True WYSIWYG: the user edits the rendered document and the Markdown syntax is not visible (no live preview that reveals the source under the cursor). The base is ProseMirror (e.g. Tiptap) with a custom schema for the constructs from section 7: wikilinks, embeds, callouts, inline tasks, tables, canvas, and Excalidraw as blocks. Hidden metadata (tasks, formulas) is displayed as chips.

The price of WYSIWYG is round-trip fidelity. Solution: the Rust parser returns a source range for each block; the editor keeps the original block text and writes it back unchanged on save until the user edits it. Only the edited block is reformatted, by a canonical serializer with a single fixed form (bullets, headings, tables). Unknown constructs are opaque blocks whose source can be edited. Source mode (raw Markdown) is always at hand. This only works with golden tests on a real corpus, and the spike in section 4 must verify it first.

Ribbon (Office-like): tabs Home, Insert, View, Tasks, Table, Drawing, History. Contextual tabs appear based on the cursor (Table inside a table). Every button is a command from the registry. On mobile, the ribbon collapses into a bottom bar. Modes: WYSIWYG (default) and source (raw Markdown).

## 6. Vault and storage ✅

Two modes:

- **Managed** (default): files inside the app (desktop: app data, mobile: sandbox, web: OPFS), with direct sync and an optional server.
- **External vault**: any Obsidian-compatible folder, synced however you like (Syncthing, iCloud, Dropbox, git). Desktop and Android; iOS via the document picker with limitations; web only via the File System Access API (Chromium), optional.

Opinionated default folders (`Daily/`, `Tasks/`, `Inbox/`, `Attachments/`), configurable. App metadata in `.app/` (config, index, cache, embeddings); in an external vault it stays outside git and sync.

The test-vault writer stages changes in a temporary file and checks the revision again before renaming it. On Linux it also checks ownership, permissions and extended attributes before replacement. An external editor can still write after these checks. Keep external vaults read-only until replacement can preserve a competing write in that window. Watch out for Unicode normalization, case-insensitive file systems, and path length.

Linux tests exercise an atomic exchange with a recovery directory on the same filesystem and outside the vault. The previous file remains at a recovery path, including writes made later through an already open file descriptor. The proposed version takes the note's original path. This makes the exchange a recovery primitive. An external editor can still write or replace the live path, so avoid an automatic reverse swap. Before enabling this flow, define durable recovery records, how to surface both versions, and how to verify the behavior on each supported filesystem.

## 7. Format: Obsidian-flavored Markdown ✅

Reading and writing: YAML frontmatter (properties), wikilinks `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `[[Note^block]]`, embeds `![[...]]`, callouts, tags, block IDs `^id`, comments `%% %%`, GFM tables, fenced blocks, math, Mermaid, footnotes. HTML is rendered sanitized, but the app does not write it.

Unknown constructs are preserved verbatim and displayed as source. The parser returns source ranges so edits are surgical. Test corpus: a real Obsidian vault + custom edge cases. CI verifies that loading and saving an untouched note is byte-identical.

## 8. Tasks ✅

Two equivalent forms.

**a) Inline task** in the style of the Tasks plugin with metadata in the Dataview inline-field format:

`- [ ] Text [start:: 2026-12-05] [scheduled:: 2026-12-08] [due:: 2026-12-10] [priority:: high] [repeat:: every week] [id:: t8f3k]`

Fields follow the Dataview format in the Tasks plugin: `created`, `start`, `scheduled`, `due`, `completion`, `cancelled`, `priority` (highest to lowest), `repeat`, `dependsOn`, `id` (verify against the current Tasks plugin documentation). The internal model is independent of serialization, and the default serializer is Dataview `[key:: value]`. The Tasks plugin's emoji format is read-only (optional import), and a line with emoji is not rewritten until the user edits it. In WYSIWYG, metadata is displayed as hidden chips (date, priority, recurrence); raw tokens are not visible. Clicking a chip opens an editor; in source mode everything is visible.

**b) Task as a note**: a file `Tasks/Name.md` with frontmatter (`type: task`, status, start, scheduled, due, priority, recurrence, project, tags, id, created) and a body.

**Promotion** (`task.promote`): a file is created, metadata moves to frontmatter, and the inline line is replaced with `- [ ] [[Name]]`. In the editor the line still looks like a task with chips (read from frontmatter), so the change is seamless. In Obsidian it is a normal checkbox with a wikilink. The source of truth for a promoted task is the note's frontmatter. Checking it anywhere updates both the frontmatter and the checkbox character in referring lines. The reverse is `task.demote` (merge back).

**Recurrence**: after completion, the next occurrence is computed (from the due date or completion date, as in Tasks). Inline: a new line is inserted. Note: dates are shifted in place and the completion is written to `completions:` in frontmatter. ❓ confirm.

**Queries**: a native query engine over the index. For read compatibility, a subset of \`\`\`tasks blocks (not done, due before/after, sort, group, filters by path and tag).

**Views**: Today, Upcoming, Inbox, Projects, Board (Kanban), Calendar, later Gantt. Also dependencies, reminders (local notifications), quick capture (global shortcut, widget), and natural-language dates (“tomorrow at 9”).

## 9. Tables and the spreadsheet view

The source of truth is a valid GFM table. Formulas are written directly into the cell after the computed value as a comment `%% =SUM(B2:B3) %%`. The `ondreu/markdown-spreadsheets` plugin uses the same convention according to its description in the Obsidian plugin catalog, and Simple Table Formulas is similar, so adopting the syntax gives compatibility for free. 🔬 The agent should take inspiration from the current version of the markdown-spreadsheets plugin (code, tests, and documentation in the repository, not an older README): formula grammar, functions, conditional formatting rules, and how they are stored. Adopt the syntax and behavior, not the code (the plugin is MIT; verify the license).

- A cell contains the last computed value followed by a comment with the formula, e.g. `22 140 %% =SUM(B2:B3) %%`. Obsidian hides the comment; a viewer without `%%` support shows the number followed by the formula text. The app recalculates the formula and overwrites the value.
- The formula travels with the cell: sorting, row copying, and line-level git diffs work without a block ID and without a sidecar file.
- GFM cannot express conditional formatting, column widths, or column types. ❓ OPEN-2: where to store them. Options: a comment block `%% sheet ... %%` below the table, or `.app/` (non-portable). Recommendation: a block below the table. I have not determined exactly where the plugin stores its formatting rules; verify in the repository.

Grid view: spreadsheet-like keyboard handling, selection, TSV copy, sorting and filters (view only), formulas (A1 references, ranges, SUM, AVG, COUNT, IF, LOOKUP, cross-table references and references to note properties), conditional formatting, CSV and XLSX export. GFM limitations remain: header always present, single-line cells, per-column alignment. The formula engine is a Rust library, deterministic, offline, with cycle detection. v1 target: about 2,000 rows.

## 10. Bases and database views

Support for `.base` files (Obsidian Bases format, YAML): reading and writing a subset (filters, properties, formulas, table/card/list views). 🔬 Spike: download the current specification from the Obsidian documentation and build a parser. Preserve unknown keys. Our extensions (Board, Calendar) as keys that Obsidian ignores. The same query engine serves tasks, Homepage, and views.

## 11. Canvas and drawings

**Canvas**: JSON Canvas (`.canvas`, open specification jsoncanvas.org), nodes for text, file, link, group, and edges. Reading and writing without losing unknown fields. A native canvas editor rendered on the GPU or canvas.

**Excalidraw**: integrated editor (MIT-licensed component, another reason for the webview UI). Native `.excalidraw` format (JSON), best-effort import and export of `.excalidraw.md` from the Obsidian plugin. The embed `![[drawing.excalidraw]]` displays SVG. ❓ OPEN-3: also store a `.svg` preview alongside for display outside the app?

## 12. Homepage

Opinionated start screen: note timeline (recent, daily), today's and overdue tasks, week and month calendar, quick capture.

Connectors are built in behind the `Connector` trait. V1: calendar via ICS/CalDAV and Google Calendar (OAuth). Later email, GitHub, and others. A note can be created from an event with a single command from a template (title, time, participants, link) with `event_uid` in frontmatter to avoid duplicates. Tokens in the system key store.

## 13. Git history ✅

The managed vault is a git repository and history is a built-in feature, not a plugin.

- **Auto-commit**: debounce on idle (default 30 s) and on closing or switching notes. Generated message, e.g. “edit: Note.md”. The commit author indicates the source (user vs. agent, e.g. Hermes), so agent changes can be filtered and reverted in bulk.
- **UI**: note history (version list, line- and word-level diff, preview, restore version), whole-vault timeline, restoring a deleted note via git, optionally blame.
- **External vault**: if it is already a git repository, the app does not commit without explicit consent. Otherwise it offers initialization.
- `.app/` and large binaries in ignore. No Git LFS in v1.
- Git is history and backup, not sync transport. Optionally a git remote as a backup push. Device-to-device synchronization goes through the sync protocol (section 14).
- Implementation: 🔬 evaluate `gix` (pure Rust) vs. `git2` (libgit2), including cross-compilation for iOS and Android. Behind a `History` trait, start with what works on all targets.
- Commands: `history.list`, `history.diff`, `history.restore`, `history.snapshot` (named point).

## 14. Sync ✅

- **Direct sync and server**: Paired clients sync directly when they can reach each other. An optional Rust server runs as a binary or in Docker and stores encrypted changes for devices that come online at different times. Both paths use the same change format and conflict rules.
- **Protocol v1**: file-based, hash-based (version manifest), resumable transfer, deletes as tombstones.
- **Conflicts**: Track the last common revision. Merge nonoverlapping text edits against that base and preserve both versions when edits overlap or the base is unavailable. Use [Proton SDK Sync](https://github.com/ondreu/proton-sdk-sync#conflicts) as a reference for recoverable conflict copies.
- **Background sync**: A desktop process can sync while running. Mobile scheduling is controlled by Android and iOS. The web client primarily syncs while open, with WebRTC as a candidate for direct connections. Resume queued changes when the app returns to the foreground.
- Live collaboration and CRDTs (Loro or yrs) only later and only for text.
- **Encryption**: Authenticate and encrypt transport. Use end-to-end encryption for stored changes and index locally. ❓ OPEN-4: Key distribution, rotation, and recovery.
- **Authentication**: revocable device tokens, pairing by code or QR.

## 15. Search, RAG, and graphs

- **Full-text**: BM25 (tantivy or SQLite FTS5, 🔬 choose based on mobile requirements). Hybrid query = BM25 + vectors + rerank.
- **Semantics**: chunking by headings and blocks, embeddings locally (ONNX or candle, a small multilingual model that must handle Czech) or through the chosen provider. The vector index is derived, per device, and not synced.
- **Wiki graph**: explicit links, tags, backlinks. Layout (Barnes-Hut) in Rust or WASM, rendering on the GPU. Target 10,000 nodes smoothly, a local graph around the current note.
- **RAG graph**: semantic edges (top-k similar notes and chunks above a threshold), topic clusters, optional entity extraction via LLM (opt-in). A toggle or overlay with the wiki graph.
- AI answers cite sources (note + block); a click opens the location.

## 16. AI and the agent interface

- **Providers**: Anthropic, OpenAI-compatible, local (Ollama, llama.cpp). The user configures keys and models; no mandatory cloud service.
- **In the app**: a side panel (chat over the vault) and inline actions (summarize, rewrite, extract tasks, suggest links), always as a suggestion or diff for confirmation.
- **External agents (Hermes)**: the same command registry exposed as a CLI, MCP over stdio (`app mcp`), and MCP over streamable HTTP with a token. Hermes writes it to `~/.hermes/config.yaml` under `mcp_servers`. Reading directly from files is allowed; writes go through the core.
- **Permissions**: scoped tokens (folders, read, write, delete). Deletion and bulk changes only with confirmation or through an approval queue. Rate limits, audit log, and git commits with the agent as author.
- **Security**: note, web, and email content is untrusted input (prompt injection). Tools must not gain elevated rights from content, and destructive actions never run automatically.

## 17. Appearance and UX

Appearance reference: screenshots of SolidCraft v0.54.1 (main window, Start screen, Preferences) held by the author. Below is what we take from them. The screenshots show both dark and light mode, and they inform our default dark and light themes (see Themes).

**Window and ribbon**

- Top bar: logo and name, home, File menu, save, back and forward, document tabs with a + button, settings, help, report a bug, and version on the right (plus sync status in our app).
- Ribbon: a row of tabs; the active tab is a solid blue pill. Below it, large buttons with an icon and label, grouped into groups. The group name is at the bottom with a dropdown arrow. On the right, a Search commands field with a shortcut (Ctrl/Cmd+K in our app).
- To the left of the ribbon is a workspace selector with a blue strip at the top. Our workspaces: Writing, Tasks, Planning, Graph and research, Drawing.

**Panels and dialogs**

- Floating panels with rounded corners, a subtle shadow, and a drag handle. The browser is a tree with an eye icon and search (Files, Outline, Backlinks in our app). At the bottom is a History panel with playback and a timeline of steps (Git history in our app, section 13).
- Panel style is a choice of Floating or Compact. Layouts are named presets (Modeling, Sketch, Render, Inspection, Classic); users can save their own and they are bound to a profile.
- A command opens a small dialog docked on the right: title, one-line description, a focused field (blue border), and Cancel and OK buttons.
- At the bottom center is a floating view bar shaped like a pill. In our app it switches editor modes and controls the graph.

**File screen (backstage)**

- A wide, saturated blue left menu with shortcuts in a monospace font aligned to the right and a Back to document link (Esc).
- On the right, large action cards (New, Open, Import), a Recent list, and a Samples gallery with previews. In our app: new vault, external vault, import from Obsidian, recent vaults, sample vault.

**Preferences**

- A modal window with search (Ctrl F), left navigation by group (Appearance, Work, Input, Extend), segmented toggles and checkboxes, and a profile choice at the bottom. SolidCraft also has an Assistant group; in our app it is AI settings.

**General character**

Dark mode: blue-gray background, panel surfaces one step lighter, a single blue accent. Light mode: near-white to light-gray background, white panels and cards with a subtle gray border, dark blue text, and the same blue accent. In both modes the top bar stays dark and the File screen's left menu stays saturated blue (more muted in dark mode, brighter in light mode). A selected item or card has a blue border and blue fill (light in light mode, dark in dark mode). Other colors are used only with meaning (X, Y, Z axes in the ViewCube; priority and task status in our app). Dense but airy sans-serif typography, subtle borders, rounded corners, Czech as the default UI language. Everything is reachable by keyboard shortcut or command search.

**Themes ✅**

- Base: default dark and light themes based on SolidCraft (see General character), each in variants by accent color (blue default, then green, purple, orange, red, pink, teal). The accent also subtly influences the tint of surfaces.
- Community palettes as built-in themes: Catppuccin (Latte, Frappé, Macchiato, Mocha), Dracula, plus Nord, Gruvbox, Solarized, Tokyo Night, and Rosé Pine. Verify palette licenses.
- Design tokens are semantic: surface, elevated surface, border, text, muted text, accent, success, warning, error, selection, link. Domain tokens on top: task priorities and states, chip colors, graph nodes and edges (both wiki and RAG), search highlights, code colors. A theme is a file (TOML or JSON) with a palette and a mapping to tokens.
- Users add a custom theme as a file. From a named palette (as with Catppuccin), tokens are derived automatically by a mapping template and can be overridden manually.
- The Follow system option switches between a pair of themes (e.g. Latte and Mocha). The accent is independent of the theme.
- When a theme loads, contrast is checked (WCAG AA) and unreadable combinations are reported.
- The theme applies everywhere: editor, tables, graph, canvas, Excalidraw (its light and dark modes map to the theme), code, calendar, web, and mobile. The theme and panel layout are part of the settings profile.

UX: Czech and English from the start (i18n), accessibility (keyboard, contrast, screen readers). Mobile: bottom bar, gestures, quick capture.

## 18. Performance and quality

Targets: desktop start under 1 s, note open under 50 ms, typing without lag (under 16 ms per keystroke) in a 50,000-word note, incremental indexing of a 10,000-note vault under 3 s after start, search under 50 ms. Tests: round-trip corpus, parser property tests, sync conflict tests, benchmarks in CI.

## 19. Phases

- **Phase 0, spikes (2 to 3 weeks)**: UI stack (OPEN-1), round-trip corpus and parser, task serialization, git library selection. Output: ADR records.
- **Phase 1, core + CLI + MCP**: vault, parser, index, wikilinks and backlinks, inline tasks + query, git auto-commit, BM25. Output: Hermes works with the vault over MCP.
- **Phase 2, desktop**: WYSIWYG editor, ribbon, tasks (both forms + promotion), Homepage without connectors, history in the UI, wiki graph.
- **Phase 3**: server, sync, web, managed vault.
- **Phase 4**: mobile (iOS, Android), notifications, quick capture.
- **Phase 5**: embeddings, hybrid search, RAG chat, RAG graph.
- **Phase 6**: tables with formulas, Bases, JSON Canvas, Excalidraw, calendar connectors.

Definition of done for each phase: feature + tests + round-trip without regressions + documentation.

## 20. Rules for the implementation agent

1. Read this document before coding. Record architecture changes as ADRs in `docs/decisions/`.
2. Do not go beyond the current phase. Later-phase items only as interfaces and traits.
3. Every vault write goes through the core. No direct writes from the UI layer.
4. Every new format construct: parser + serializer + round-trip test + test for unknown constructs.
5. No `unwrap` or `panic` on write paths. Return typed errors. Data loss is a blocker.
6. Small commits, green CI (fmt, clippy, tests, benchmarks). Mobile and WASM compile in CI from phase 0.
7. Write unclear or missing things into Open questions; do not guess.
8. Prefer maintained and permissively licensed new dependencies, and justify each in an ADR.

## 21. Open questions

OPEN-1 UI stack · OPEN-2 table metadata storage · OPEN-3 SVG preview for drawings · OPEN-4 sync key management · OPEN-5 default theme and accent color · product name · core and server license and server funding · embedding model · Bases version and subset · behavior of recurring note tasks · external vault on iOS.
