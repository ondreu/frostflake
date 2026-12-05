# Design draft for an all-in-one PKM in Rust

Version 0.1 · draft for the author and implementation agent. ✅ Decision · ❓ Open question for the author · 🔬 Prototype before committing. Working product name is TBD.

## 1. Goal

Build one application for notes, personal knowledge management, and tasks across Windows, macOS, Linux, iOS, Android, and web. Integrate features natively with opinionated defaults, Rust performance, and deep AI integration. Aim for partial Obsidian compatibility so users can open the same vault in Obsidian without breaking it.

V1 excludes plugins, character-by-character co-editing and shared cursors, full parity with Obsidian plugins such as Dataview and Templater, a custom note format, and a third-party hosted service.

## 2. Principles

1. Files are the source of truth. Indexes, caches, and embeddings are derived data and can be deleted at any time.
2. Round trips preserve unknown content byte for byte. Untouched blocks retain their formatting.
3. Obsidian-flavored Markdown is the primary format. HTML is a fallback for rendering.
4. One core owns the command registry, following the SolidCraft model. The GUI, ribbon, command palette, CLI, MCP, and HTTP API execute the same commands.
5. The core is the only vault writer. It validates writes, applies them atomically, and records Git commits for GUI and agent changes.
6. Build in features with sensible defaults and a small set of configuration options.
7. Preventing data loss is the highest priority. Every format change gets golden and round-trip tests.
8. AI is a first-class feature and operates within the permissions granted by the user.
9. Design for offline use with optional networking.

## 3. Architecture

The Cargo workspace consists of these crates.

- `core` for the vault, model, index, and command registry
- `md` for parsing Obsidian-flavored Markdown and mapping it to source ranges
- `tasks`, `tables` for formulas, `canvas` for JSON Canvas, `bases`, and `graph`
- `search` for BM25 and vectors
- `history` for Git
- `sync` for the protocol and client, and `server` for axum
- `ai` for providers, RAG, and tools
- `cli` and `mcp`
- `app` for the UI shell

The UI on desktop, mobile, and web sends commands to the core. The core compiles natively for desktop and mobile and to WASM for web. Mobile apps call it through Tauri or FFI.

## 4. UI stack ❓ OPEN-1 🔬

SolidCraft uses egui and wgpu. A note-taking app also needs a rich-text editor, international input method support, mobile keyboards and selection, accessibility, and the Excalidraw React component.

Evaluate a Rust core with a webview UI through Tauri 2 on desktop and mobile. Use the same frontend on the web. A custom design system, a fast core, and GPU or canvas rendering for the wiki graph, RAG graph, and canvas should provide the intended feel.

Spend up to two weeks prototyping a WYSIWYG editor in Tauri on desktop, Android, and iOS. Use ProseMirror through a library such as Tiptap and cover wikilinks, inline tasks, and a table. Verify byte-exact Markdown round trips, responsive input with diacritics, touch selection, responsiveness in a 50,000-word note, and the WASM core in the browser. Dioxus in a webview with the same core is the fallback. Consider a pure Rust UI for graph views.

## 5. Editor ✅

The user edits the rendered document in WYSIWYG mode. Markdown syntax stays hidden, including under the cursor. ProseMirror, for example through Tiptap, uses a custom schema for section 7 constructs including wikilinks, embeds, callouts, inline tasks, tables, canvas blocks, and Excalidraw blocks. Metadata such as tasks and formulas appears as chips.

To preserve round-trip fidelity, the Rust parser returns a source range for each block. The editor keeps the original text and writes it back verbatim until the user edits that block. A canonical serializer reformats edited blocks with consistent bullets, headings, and tables. Unknown constructs are opaque blocks with editable source. Raw Markdown mode is always available. Golden tests against a real corpus and the spike in section 4 must verify this approach.

The Office-style ribbon has Home, Insert, View, Tasks, Table, Drawing, and History tabs. Contextual tabs appear based on the cursor, for example Table inside a table. Each button runs a registered command. On mobile, the ribbon collapses into the bottom bar. The editor defaults to WYSIWYG and also offers raw Markdown.

## 6. Vault and storage ✅

- **Managed vault.** The default mode stores files in desktop application data, the mobile sandbox, or web OPFS. Sync uses the project server or a direct connection between paired devices.
- **External vault.** Any Obsidian-compatible folder with a sync option of the user's choice, such as Syncthing, iCloud, Dropbox, or Git. Support desktop and Android. Use the document picker on iOS within its limits. Web support is optional through the File System Access API in Chromium.

Default folders such as `Daily/`, `Tasks/`, `Inbox/`, and `Attachments/` are configurable. Application metadata, including config, indexes, caches, and embeddings, lives in `.app/` and stays out of Git and sync for an external vault.

Write atomically through a temporary file and rename. Detect external changes with a watcher and content hashes. Check the hash before replacing an externally modified file. Account for Unicode normalization in filenames, case-insensitive filesystems, and path length limits.

## 7. Format and Obsidian-flavored Markdown ✅

Read and write YAML frontmatter properties, wikilinks such as `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, and `[[Note^block]]`, embeds such as `![[...]]`, callouts, tags, block IDs such as `^id`, `%% %%` comments, GFM tables, fenced blocks, math, Mermaid, and footnotes. Sanitize HTML when rendering and preserve its source.

Preserve unknown constructs verbatim and display them as source. The parser returns source ranges for precise edits. The test corpus includes a real Obsidian vault and synthetic edge cases. CI verifies that loading and saving an untouched note preserves its bytes.

## 8. Tasks ✅

Tasks have two equivalent forms.

**Inline task.** Use Tasks plugin-style checkboxes with metadata in Dataview inline fields.

`- [ ] Task text [start:: 2026-12-05] [scheduled:: 2026-12-08] [due:: 2026-12-10] [priority:: high] [repeat:: every week] [id:: t8f3k]`

Verify the Dataview-style fields against current Tasks documentation, including `created`, `start`, `scheduled`, `due`, `completion`, `cancelled`, `priority` from highest to lowest, `repeat`, `dependsOn`, and `id`. The internal model is independent of serialization. The default serializer uses Dataview `[key:: value]` fields. The Tasks emoji format is supported for optional import. Preserve an emoji task line as written until the user edits it. WYSIWYG shows metadata in chips for date, priority, and recurrence. Clicking a chip opens an editor. Source mode exposes the raw tokens.

**Task note.** Use `Tasks/Title.md` with a body and frontmatter for `type: task`, status, start, scheduled, due, priority, recurrence, project, tags, ID, and creation date.

**Promotion.** The `task.promote` command creates a file, moves metadata into frontmatter, and replaces the inline line with `- [ ] [[Title]]`. The editor still renders it as a task with chips sourced from frontmatter. Obsidian displays a normal checkbox with a wikilink. The note's frontmatter is the source of truth. Toggling a checkbox anywhere updates both the frontmatter and the checkbox characters in referring lines. Use `task.demote` to merge the task back into an inline line.

**Recurrence.** After completion, calculate the next occurrence from either the due date or completion date, as in Tasks. Insert a new line for an inline task. For a task note, update the dates in place and record the completion under `completions:` in frontmatter. ❓ Confirm this behavior.

**Queries.** A native query engine operates over the index. For compatibility, read a subset of fenced `tasks` queries covering incomplete status, due dates before or after a date, sorting, grouping, and path and tag filters.

**Views.** Today, Upcoming, Inbox, Projects, Kanban board, and Calendar, with Gantt later. Include dependencies, local reminders, quick capture through a global shortcut or widget, and natural-language dates such as “tomorrow at 9.”

## 9. Tables and spreadsheet view

A valid GFM table is the source of truth. Place formulas in a comment after the calculated value in the same cell, for example `%% =SUM(B2:B3) %%`. The Obsidian plugin catalog describes this convention for `ondreu/markdown-spreadsheets`. Simple Table Formulas uses a similar convention. 🔬 Review the current Markdown Spreadsheets repository code, tests, and docs for formula grammar, functions, formatting rules, and storage. Use the syntax and behavior as a reference and verify the plugin's MIT license.

- A cell holds the last calculated value followed by the formula comment, for example `22 140 %% =SUM(B2:B3) %%`. Obsidian hides the comment. A viewer without `%%` support displays the value followed by the formula. The app recalculates and updates the value.
- The formula travels with the cell. Sorting, copying rows, and line-based Git diffs work without a block ID or sidecar file.
- GFM cannot represent conditional formatting, column widths, or types. ❓ OPEN-2 asks where to store them. Options include a `%% sheet ... %%` comment block below the table or a non-portable entry in `.app/`. Prefer the comment block. Verify where the plugin actually stores its formatting rules.

The grid supports spreadsheet-style keyboard navigation, selection, TSV copy, view-only sorting and filtering, formulas, conditional formatting, and CSV and XLSX export. Formula features include A1 references, ranges, SUM, AVG, COUNT, IF, LOOKUP, cross-table references, and note properties. GFM still requires a header and single-line cells and provides column-level alignment. Implement the formula engine as a deterministic, offline Rust library with cycle detection. Target around 2,000 rows for v1.

## 10. Bases and database views

Read and write a subset of Obsidian Bases `.base` YAML files, including filters, properties, formulas, and table, card, and list views. 🔬 Use the current Obsidian specification to prototype the parser. Preserve unknown keys. Add board and calendar extensions through keys Obsidian ignores. Tasks, the homepage, and views use the same query engine.

## 11. Canvas and drawings

**Canvas.** Read and write the open JSON Canvas format described at jsoncanvas.org. Support text, file, link, and group nodes, plus edges. Preserve unknown fields. Render the native editor with the GPU or a canvas.

**Excalidraw.** Integrate the MIT-licensed editor, which is another reason to use a webview. Use the native `.excalidraw` JSON format and provide best-effort import and export of the Obsidian plugin's `.excalidraw.md`. Render `![[drawing.excalidraw]]` as SVG. ❓ OPEN-3 asks whether to also save an adjacent `.svg` preview for external viewing.

## 12. Homepage

The homepage has a timeline of recent and daily notes, tasks due today and overdue tasks, week and month calendars, and quick capture.

Built-in connectors implement a `Connector` trait. V1 includes ICS or CalDAV and Google Calendar through OAuth. Email, GitHub, and others can follow. A single command creates a note from an event template with the name, time, participants, and link. Store `event_uid` in frontmatter for deduplication and tokens in the system keychain.

## 13. Git history ✅

A managed vault is a Git repository with built-in history.

- **Automatic commits.** Debounce writes during idle time, with a default of 30 seconds. Also commit when a note is closed or switched. Generate a message such as `edit: Note.md`. The commit author identifies the user or agent, such as Hermes, so users can filter or revert agent changes in bulk.
- **UI.** Show note history with versions, line and word diffs, previews, and restore. Provide a vault timeline and restore deleted notes through Git. Blame is optional.
- **External vault.** Ask for explicit consent before committing to an existing Git repository. Offer initialization when needed.
- Ignore `.app/` and large binaries. Git LFS is deferred past v1.
- Use Git for history and backup, with an optional push to a remote. Device synchronization uses the protocol in section 14.
- 🔬 Evaluate pure Rust `gix` and libgit2-based `git2`, including builds for iOS and Android. Put the implementation behind a `History` trait and start with the option that works across target platforms.
- Commands include `history.list`, `history.diff`, `history.restore`, and `history.snapshot` for a named checkpoint.

## 14. Sync ✅

- **Server and P2P.** Use Rust and axum for the self-hosted server. It retains revisions so devices can connect at different times. Paired devices can also exchange revisions directly when both are reachable. Both modes use the same revision format and conflict rules. Start verification with the server and repeat the same scenario over P2P. Keep the `SyncBackend` abstraction for future backends.
- **V1 protocol.** Use a file-level revision manifest with parent revisions and content hashes, resumable transfer, and tombstones for deletions. The client encrypts private manifest data when E2EE is enabled.
- **Continuously saved revisions.** Autosave after a short pause. Notify connected clients of new revisions promptly. Use SSE over HTTPS for server notifications, long polling as a fallback, and HTTPS requests for file transfer. Paired peers can notify each other directly. Pull and apply saved revisions to open notes and the local index. Retain the outgoing queue across restarts and reconcile missed changes after reconnect. Mobile and web resume sync when their runtime allows it. Transfer attachments independently of text changes.
- **Conflicts.** Use a three-way text merge against a common version from shared history. Preserve the open draft. If merging fails, keep both versions and expose the conflict. Aim to show a small saved edit within two seconds on a second active client on a stable connection.
- **Encryption.** Default to E2EE for new vaults using built-in sync, with an explicit vault-level opt-out and migration. Encrypt note content, attachments, filenames, and paths on the client. Use encrypted transport in both modes. Indexing and merging run on endpoints. The NAS may host an explicitly trusted endpoint that supplies scoped decrypted access to Iris while the sync service stores encrypted revisions.
- **Authentication and recovery.** Use revocable device tokens with code or QR pairing. OPEN-4 covers key exchange, recovery after losing all devices, device revocation, key rotation, and migration between encryption modes.

### Note sharing links

- A share link opens one note in the browser with read or edit permission. Read is the initial permission. Access includes only the selected note and explicitly shared attachments. Edits use expected revisions and the existing merge and conflict rules. Viewers and editors receive change notifications through SSE.
- Passwordless links require a time limit and can also be single-use. Password-protected links can be time-limited, single-use, or indefinite. Owners can revoke links and their sessions. A single-use link is redeemed by the first explicit successful open, which grants one time-limited session. Opening a password prompt or loading a chat preview leaves it available.
- In an E2EE vault, share a key scoped to the note and selected attachments. The recipient decrypts content in the browser. For password-protected links, use the password to protect the shared key. Sharing requires a reachable web service.

## 15. Search, RAG, and graphs

- **Full-text search.** Use BM25 through Tantivy or SQLite FTS5. 🔬 Choose based on mobile resource needs. Hybrid search combines BM25, vectors, and reranking.
- **Semantic search.** Chunk by headings and blocks. Generate embeddings locally through ONNX or Candle with a small multilingual model, or through a selected provider. Evaluate the first RAG prototype on an English corpus and English queries. Each device builds its own derived vector index.
- **Wiki graph.** Use explicit links, tags, and backlinks. Compute a Barnes–Hut layout in Rust or WASM and render it on the GPU. Target smooth navigation with 10,000 nodes and offer a local graph around the current note.
- **RAG graph.** Use semantic edges for the top-k similar notes and chunks above a threshold, topic clusters, and opt-in LLM entity extraction. Offer switching between or overlaying the wiki and RAG graphs.
- AI answers cite the source note and block. Clicking a citation opens the location.

## 16. AI and agent interfaces

- **Providers.** Support Anthropic, OpenAI-compatible providers, and local providers such as Ollama and llama.cpp. Users choose their keys and models. Cloud services are optional.
- **In the app.** Offer chat over the vault in a sidebar and inline actions for summarizing, rewriting, extracting tasks, and proposing links. Present edits as proposals or diffs for confirmation.
- **External agents such as Hermes.** Expose the same command registry through the CLI, MCP over stdio through `app mcp`, and MCP over Streamable HTTP with a token. Hermes configures it under `mcp_servers` in `~/.hermes/config.yaml`. Agents can read files directly and write through the core.
- **Permissions.** Scope tokens by folders and read, write, and delete actions. Deletions and bulk changes require confirmation or an approval queue. Apply rate limits, record an audit log, and identify the agent in Git commits.
- **Security.** Treat note, web, and email content as untrusted input. Content cannot grant tool permissions. Destructive actions require explicit approval.

## 17. Appearance and UX

The original visual references are SolidCraft v0.54.1 screenshots held by the author. They show its main window, start screen, and preferences in light and dark modes. The following elements informed the visual direction and default themes.

**Window and ribbon**

- The top bar contains the logo and name, Home, File, Save, Undo and Redo, document tabs with an add button, and settings, help, a bug report link, the version, and sync status on the right.
- The ribbon has a row of tabs and a solid blue pill for the active tab. Large labeled icon buttons sit in groups beneath it. Each group has a footer label with a dropdown arrow. Search Commands sits on the right with its Ctrl or Cmd+K shortcut.
- The workspace picker sits to the left of the ribbon with a blue stripe along the top. Workspaces include Writing, Tasks, Planning, Graph and Research, and Drawing.

**Panels and dialogs**

- Floating panels have rounded corners, a subtle shadow, and a drag handle. The browser uses a tree with an eye icon and search. Views include Files, Outline, and Backlinks. The lower History panel has playback and a step timeline. See section 13 for Git history.
- Panels offer Floating and Compact styles. Layouts are named presets such as Modeling, Sketch, Render, Review, and Classic. Profiles hold custom layouts.
- A command opens a small dialog docked to the right with a title, one-line description, a focused field outlined in blue, and Cancel and OK buttons.
- A floating pill-shaped toolbar at the bottom center switches editor modes and controls the graph.

**File screen**

- A wide saturated blue left menu shows right-aligned shortcuts in monospace and a Back to Document action mapped to Esc.
- Action cards on the right provide New, Open, and Import, followed by a Recent list and a Sample gallery with previews. Adapt these to new vaults, external vaults, Obsidian imports, recent vaults, and a sample vault.

**Preferences**

- A modal provides search through Ctrl+F, left navigation for groups such as Display, Work, Input, and Extensions, segmented controls and checkboxes, and a profile picker at the bottom. Include an AI settings group.

**Visual style**

Dark mode uses a blue-gray background, slightly lighter panels, and one blue accent. Light mode uses an almost-white or light gray background, white panels and cards with subtle gray borders, dark blue text, and the same blue accent. The top bar stays dark in both modes. The left menu in the File screen stays blue, with a muted shade in dark mode and a brighter shade in light mode. Selected items and cards use a blue border and fill suited to the theme. Reserve other colors for meaningful distinctions such as task priority and status. Use compact, legible sans-serif typography, subtle borders, and rounded corners. Make commands accessible through shortcuts or command search.

**Themes ✅**

- Start with the light and dark defaults described above. Include accent variants for blue by default, plus green, purple, orange, red, pink, and turquoise. The accent subtly tints surfaces.
- Consider Catppuccin (Latte, Frappé, Macchiato, and Mocha), Dracula, Nord, Gruvbox, Solarized, Tokyo Night, and Rosé Pine as built-in community themes. Verify palette licenses.
- Semantic design tokens cover surface, raised surface, border, text, muted text, accent, success, warning, error, selection, and links. Domain tokens cover task priority and status, chip colors, wiki and RAG graph nodes and edges, search highlighting, and code colors. A theme uses a TOML or JSON file with a palette and token mapping.
- Users can add a custom theme file. Named palettes such as Catppuccin derive tokens from a mapping template and support manual overrides.
- Follow System switches between a theme pair such as Latte and Mocha. Accent selection is independent.
- Validate theme contrast against WCAG AA when loading and report unreadable combinations.
- The theme applies to the editor, tables, graphs, canvas, Excalidraw light and dark modes, code, calendar, web, and mobile. Store the theme and panel layout in the settings profile.

The prototype uses English. Iris will add i18n keys in a later pass so additional UI languages can use localized copy. Support keyboard navigation, appropriate contrast, and screen readers. Mobile UX includes a bottom bar, gestures, and quick capture.

## 18. Performance and quality

Target desktop startup under one second, note opening under 50 ms, typing latency under 16 ms per key in a 50,000-word note, incremental indexing of a 10,000-note vault within three seconds after startup, and search under 50 ms. Use a round-trip corpus, parser property tests, sync conflict tests, and CI benchmarks.

## 19. Phases

- **Phase 0, spikes over two to three weeks.** Evaluate the UI stack (OPEN-1), round-trip corpus and parser, task serialization, and Git library. Record the results in ADRs.
- **Phase 1, core, CLI, and MCP.** Implement the vault, parser, index, wikilinks and backlinks, inline tasks and queries, automatic Git commits, and BM25. Hermes can use the vault over MCP.
- **Phase 2, desktop.** Implement the WYSIWYG editor, ribbon, both task forms and promotion, homepage without connectors, history UI, and wiki graph.
- **Phase 3.** Server, sync, web, and managed vault, followed by note share links.
- **Phase 4.** iOS and Android, notifications, and quick capture.
- **Phase 5.** Embeddings, hybrid search, RAG chat, and the RAG graph.
- **Phase 6.** Tables with formulas, Bases, JSON Canvas, Excalidraw, and calendar connectors.

Each phase is complete when its features, tests, regression-free round trips, and documentation are in place.

## 20. Implementation guidance

1. Read this document before coding. Record architectural changes in ADRs under `docs/decisions/`.
2. Stay within the current phase. Use interfaces and traits for features from later phases.
3. Route every vault write through the core.
4. A new format construct needs a parser, serializer, round-trip test, and unknown-construct test.
5. Return typed errors in write paths and avoid `unwrap` and `panic`. Data loss blocks release.
6. Keep commits small and CI green across formatting, Clippy, tests, and benchmarks. Compile mobile and WASM in CI from phase 0.
7. Record ambiguous or missing requirements under Open questions before deciding.
8. Prefer maintained, permissively licensed dependencies and justify each new dependency in an ADR.

## 21. Open questions

OPEN-1 UI stack · OPEN-2 table metadata storage · OPEN-3 SVG previews for drawings · OPEN-4 device pairing, key recovery and rotation, revocation, and encryption migration · OPEN-5 default theme and accent color · product name · core and server licenses and server funding · embedding model · Bases version and subset · recurrence behavior for task notes · external vaults on iOS.
