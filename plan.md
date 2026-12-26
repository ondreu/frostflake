# Frostflake plan

Dated decision log and long-term plan (December 23, 2026). Live short-term work is the kanban board `frostflake`; the latest result of every check is [docs/verification.md](docs/verification.md); dated history and superseded records are in [docs/history/](docs/history/).

## What Frostflake is

Frostflake is a local-first, Obsidian-compatible Markdown notes app: notes, graph, daily journal, tasks, tables, canvas, drawings and agent-built artifacts in one vault. A Rust core owns the model, Markdown handling, revisions, search and commands; one shared frontend (Tauri 2, React, TypeScript) builds web, Android and Linux desktop; MCP serves agents with revision-checked, audited writes. Sync works device to device or through a self-hosted server, with notes encrypted before they leave a device; conflicts resolve automatically or become reviewable pending records; a private safety net keeps snapshots and Trash. Start with [docs/README.md](docs/README.md), the [format contract](docs/format/README.md), the [UI spec](docs/ui-spec.md) and the [design index](docs/design/README.md).

## Product decisions in force

- Rust core; AGPL-3.0-or-later; `third_party/comrak` stays BSD-2-Clause (December 8, 2026) — [LICENSE](LICENSE).
- Product name Frostflake; `pkm-*` crate names stay (December 8, 2026) — [README.md](README.md).
- Platform priority web, Android and Linux; no new Windows or macOS work; Windows CI job stays a gate (December 13, 2026) — [docs/windows.md](docs/windows.md).
- English throughout; other languages later through i18n (December 7, 2026) — [AGENTS.md](AGENTS.md).
- External vaults open and index read-only until confirmed, then edited in place in their own structure (December 10, 2026) — [format contract](docs/format/README.md).
- No migrations or backward compatibility before first real use; formats freeze before alpha (December 8 and 12, 2026) — [format contract](docs/format/README.md).
- Sync has no hub dependency; devices sync directly; self-hosted server stays available (December 6, 2026) — [docs/p2p.md](docs/p2p.md), [docs/sync.md](docs/sync.md).
- Mesh membership by device approval; recovery kit is the override restoring the owner's devices (December 6, 2026) — [docs/p2p.md](docs/p2p.md).
- Adding a device: one QR code or short code, local network and relay tried at once, both people confirm; the project's relay is used for pairing only while the user has chosen nothing, and kept if the devices met there; Off or an own relay keeps both devices away from it; the six-digit pairing between devices is gone (December 24, 2026, relay part to be confirmed by the user) — [docs/crypto.md](docs/crypto.md) 4.5.
- Recovery: the 24 words or the passphrase open a new server vault, each alone; older kits with a passphrase need both (December 24, 2026) — [docs/crypto.md](docs/crypto.md) 4.12.
- No conflict-copy files; a pending conflict is a shared reviewable record with the losing side in retained history (December 14, 2026) — [docs/sync.md](docs/sync.md), [docs/sync-auto-merge.md](docs/sync-auto-merge.md).
- Sync resolves conflicts automatically; a simple prompt stays only for same words, frontmatter key or attachment, keeping both versions (December 11, 2026) — [docs/sync-auto-merge.md](docs/sync-auto-merge.md).
- Simple conflict resolver: banner, preserved working copy, base/mine/theirs compare, Adopt / Keep both / Discard / Later, revision-checked undoable write, no sidecars (December 14, 2026) — [conflict resolver](docs/design/flows/conflict-resolver.md).
- Formulas only in CSV sheets; Markdown storage and recalculation removed and not restored (December 14, 2026) — [docs/table-formulas.md](docs/table-formulas.md).
- Markdown tables near Obsidian "Markdown spreadsheets" parity without live formulas; filter/sort view-only, sort may be kept; one-time calculations may write values (December 15, 2026) — [docs/table-parity.md](docs/table-parity.md), [grid parity](docs/design/grid-parity.md).
- Knap template language in Rust with conformance fixtures, lazy on web (December 14, 2026) — [docs/design/knap.md](docs/design/knap.md).
- Object views are `.base` files; template frontmatter is the object definition; property types use `.obsidian/types.json` (December 13–14, 2026) — [docs/objects.md](docs/objects.md).
- Welcome screen: the snowy page; notebooks first, other ways in beside them, My own way smaller; the sample notebook is Snowbox, and an earlier Guide still opens (December 25, 2026) — [UI spec](docs/ui-spec.md#welcome).
- Hearth home grid in `.frostflake/`, one artifact per card; click applies with Undo; session-only in unconfirmed external vault; default start screen (December 12, 2026) — [docs/design/hearth.md](docs/design/hearth.md).
- Artifacts interact with the vault; habit tracker data in daily-note frontmatter or CSV attachment, chosen at setup (December 14, 2026) — [artifact vault API](docs/design/artifact-vault-api.md).
- Plainva inspiration only, no copied code; Obsidian portability is a hard constraint (December 14, 2026) — [Plainva comparison](docs/design/plainva-comparison.md).
- Encrypted-vault mode after known gaps and bugs; needs Argon2id, 6-digit PIN with hardware-enforced three-try lockout, recovery-phrase unlock and idle lock (December 14, 2026) — [docs/security/at-rest.md](docs/security/at-rest.md).
- OS-level encryption first: document, read-only detection, Settings line and notice, MCP status (December 14, 2026) — [docs/security/at-rest.md](docs/security/at-rest.md).
- Experimental Blood migration branch only after compiler release and stability; never replaces Rust on `main` without user decision (December 14, 2026) — [AGENTS.md](AGENTS.md).
- Hidden folders including `.obsidian/`, `.trash/`, `.frostflake/` sync; `.git/`, workspace layout and OS junk stay local with per-vault toggles/patterns (December 10, 2026) — [docs/sync.md](docs/sync.md).
- Property types vault-wide in `.obsidian/types.json`; changes never rewrite values; `.frostflake/types.json` object store removed (December 13, 2026) — [docs/objects.md](docs/objects.md).
- Nightly builds are a public GitHub pre-release: Linux AppImage first, unsigned Windows installer, Android APK signed with a test key in a GitHub secret (December 10, 2026) — [docs/nightly.md](docs/nightly.md).
- Web server mode leaves no files; session starts only with approval from another device, default eight hours (December 8, 2026) — [docs/web-server-mode.md](docs/web-server-mode.md).
- Crypto has no external audit for now: document, self-review, challenge, automated checks (December 11, 2026) — [docs/crypto.md](docs/crypto.md).
- Agents handle their own build output and merged worktrees within absolute limits; Iris tasks of 10–12 hours may run (December 12 and 15, 2026) — [AGENTS.md](AGENTS.md).
- Swarm: kanban `frostflake` is live state; `plan.md` is dated decision log and long-term plan (December 15, 2026) — [AGENTS.md](AGENTS.md), [roles](docs/roles/README.md).
- Machine PR merges on six green checks on exact head plus Reviewer GO; speed mode through January 4, 2027 narrows review to data-safety paths, allows one known-flake rerun, one PR per feature, one deploy a day (December 15 and 21, 2026) — [AGENTS.md](AGENTS.md).
- Triage: only possibly intended behaviour or look/taste questions go to the user (FIX/KEEP/LATER); obvious bugs, including data-integrity ones, are fixed straight away (December 16, 2026) — [AGENTS.md](AGENTS.md).
- Dana/Dev loop: each finding is FIX or DECIDE; Dev fixes FIX with failing-first tests and a six-job gate, and the next Dana run re-checks every fix (December 14, 2026) — [roles](docs/roles/README.md).
- Claude is Orchestrator and Architect via the Iris MCP bridge; Hermes workers are single Dev `ff-dev-core`, Reviewer and Dana (December 18, 2026) — [roles](docs/roles/README.md).
- Conventional UI contract: drag and drop, right-click menus, keyboard and selection habits everywhere (December 18, 2026) — [conventional UI](docs/design/conventional-ui.md).
- Vault presets and profile sliders dropped; new notebook is an object notebook, opened folder is a folder notebook with Explorer and Databases (December 19, 2026) — [object notebook](docs/design/object-notebook.md).
- Sync device graph is a view only; links between other devices (slice 2) cancelled unless user asks (December 19, 2026) — [sync graph](docs/design/sync-mesh-graph.md).
- Right side panel is an inspector: one section frame, Outline, margin-only comments, graph peek, per-device layout, attachment info (December 21, 2026) — [side panel](docs/design/side-panel.md).
- Bases redesign: one PR; view change saves at once with Undo; pinboard removed (key stays, view shows as table); quiet settings; cell editor never changes column width (December 22, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Phone: bottom dock Home/Explorer/add/Tasks/Daily; Inbox/AI/Graph Home tiles; bottom Back; bottom-sheet menus; best result by search; Quick access default home, Hearth kept per device; AI over open note (December 22, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Objects: properties under title, compact, hideable; all objects of a type including templates share properties, with warning before removal; type overview is its base; no second table or presets (December 22, 2026) — [docs/objects.md](docs/objects.md).
- Object dates and bulk changes: new types get `created`/`updated`; `updated` moves only on human or authorized AI edit, once per editing session; existing types after preview; split/merge types and merge objects all-or-nothing with one Undo, also MCP with approval (December 22, 2026) — [docs/objects.md](docs/objects.md).
- Hearth cards: built-in unchanged cards read without question and write only on press, with Undo; other cards keep Run and prompts; refused card stays quiet until pressed (December 22, 2026) — [docs/design/hearth.md](docs/design/hearth.md).
- Colour schemes: many open-licensed themes beside Glacier (default, unchanged); light/dark chosen apart; theme sets every role, text ≥4.5:1; no Vaporwave (December 22, 2026) — [docs/design/FOUNDATIONS.md](docs/design/FOUNDATIONS.md).
- Tasks: only vault-marked checkboxes (`#task`) are tasks, mark hidden outside Source; tasks are panels; one edit window; Task object in `Tasks/` owns fields while line is a link; cancelled has own look; one PR (December 22, 2026) — [tasks flow](docs/design/flows/tasks.md), [docs/ui-spec.md](docs/ui-spec.md).
- AI workspace: one PR; Ask first (default), Ask once, Don't ask; unconfigured AI invisible; skills in `.frostflake/skills/` sync; agents started by desktop app or `pkm-mcp --agents`, never by synced line; AI writes in note with caret; web research via chosen search service; desktop CSP allows localhost (December 22, 2026) — [AI workspace](docs/design/ai-workspace.md).
- Android fast capture: native screen with on-disk queue, closing saves; shares to Inbox; camera is phone app; durable write gates close; capture waits for its notebook; refused file stays on phone until retried (December 22, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- New notebook/import: ask Objects (recommended) or My own way; import Keep as is or Turn into objects; uncertain stays plain; source read-only; nothing dropped; copy keeps names/non-UTF-8; MCP import needs approval (December 22, 2026) — [docs/import.md](docs/import.md).
- Note editor is a block editor: Ctrl/⌘ A block then note; whole-block selection/actions; click never moves/resizes; one calm toolbar row; no Markdown outside Source; only edited bytes change; whole-block patches planned against bytes (December 22, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Canvas: floating toolbar outside card; edges reconnect; live bases/notes/CSV/drawings/PDFs/sound/web/tasks/Hearth cards; plain JSON Canvas with `tasks`/`hearth` fences; core `reconnect` (December 22, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- CSV grid like Excel: drag moves/fills; typing in cell; column/menu headers; formula references by click; "Insert total" into chosen empty cell; freeze; inline Markdown; CSV in note shares table handles/menus/keys; formulas CSV-only (December 23, 2026) — [grid parity](docs/design/grid-parity.md).
- AI chat: chats per vault preserved; provider/key shareable; MCP tools; Ask first default; MCP beside OpenAI-compatible/Anthropic; artifacts test-run and repaired; Artifact object type; no "sent to" notes (December 23, 2026) — [AI workspace](docs/design/ai-workspace.md).
- Canvas cards: links show the page itself, a card only for sites that refuse frames or were set to one (`cardSites`; December 26, 2026); YouTube gets the app's address as referrer, on Linux through a page on 127.0.0.1; `textSize: "large"` in new text cards, existing cards unchanged; equal-gap guides while moving; double click on a corner fits; canvases and drawings list as galleries; the view moves without React and rests on whole pixels (December 24, 2026) — [docs/ui-spec.md](docs/ui-spec.md), [docs/web-embeds.md](docs/web-embeds.md).
- Canvas/graph/diagrams/drawings: left-drag box select, middle/right pan, wheel scroll or zoom setting (scroll default), right-angled arrows, canvas menu; graph names by zoom, touch second tap opens; diagram editor window; Excalidraw defaults (December 23, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Graph look "Map": one connected graph with color groups as adjoining, lightly tinted areas in the color of the object type, under every note, linked or not; no snowflake layout (December 26, 2026); similar notes on demand for the note in focus; pointing dims the rest softly (December 25, 2026) — [docs/ui-spec.md](docs/ui-spec.md), [graph](docs/design/graph-force.md). Open: a list of missing links with a Link button, once the user says where the link is written.
- Search: one search on Hearth/switcher/phone/Deep search over text, titles, tags, properties; passage preview opens at match; Deep filters type/tag/folder/date, words vs meaning; local model offered once with size/SHA-256/removal; nothing leaves device; 10,000 notes under a second (December 23, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Search index on disk (desktop, Android): SQLite in the app's own data, one per vault, derived and rebuilt without a question; deleted with the vault, size and Rebuild in Settings; web and standalone `pkm-mcp` stay in memory (December 24, 2026) — [search index](docs/perf/2026-12-24-search-index.md).
- Note editor requests: one drop position; title/properties excluded; slash query replaced; date links; "New object…" first in @; links switch link/content/card; any checkbox status incl. embeds; Ctrl/⌘ F; no inline-code decoration; spacing/caret settings (December 23, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Phone: caret above toolbar/keyboard; Enter compat; toolbar slides; hold handle moves block; Back path then Home then two Backs exit; Hearth clear of status bar; no line-width setting; leaving backgrounds app (December 23, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Shell/settings/Daily: right-click working menu; block Outline removed from Daily; system locale default for dates; every platform opens last vault; switcher leads to Welcome; Duplicate removed; Hearth lines separate paragraphs; object vault ignores old daily-template path; Linux app own paste command (December 23, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Phone, dictation and tasks widget: a touch in a menu chooses only when it did not move; 28px margin left of a note for the handles; dictation uses the phone's own recognizer first and Android's speech service only after the user was told once that speech may leave the phone; a widget tick goes through `Vault::edit_seen_task` and writes nothing when the task is not certain (December 25, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Capture names: saved as `YYYYMMDDHHmm.md` (local time, numbered when taken), the title as typed in `title`; people see the title everywhere but Explorer and the rename field; finishing names the file by its title, links follow, one Undo; older captures are not renamed (December 24, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Inbox/tasks/daily: vault rules define Inbox and daily note (folder/property/tag, all/any) and task tag with preview count; captures/tasks/daily follow rules; finished capture to Trash/property/folder/combination; "Convert to" Task/Note/Object; no property mapping; converted/appended in Trash with Undo; rules in synced `.frostflake/rules.json`; daily date from name; unreadable rules keep usual capture (December 23, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Objects/bases/tables: base works like table (select/copy/paste/fill/clear/one Undo); all note tables share Grid selection; property rename/kind change in all notes; default template user choice; every left-panel row opens a list including canvases/drawings; type without key properties starts as cards; new vault has no example files, Welcome offers Guide vault (December 23, 2026) — [docs/objects.md](docs/objects.md), [docs/ui-spec.md](docs/ui-spec.md).
- Object list: types and kinds of files (tables, drawings, canvases, artifacts, views, files) are equal: same menu, icon and colour in Settings, one order the person sets, in `.frostflake/objects.json`; ready-made types in one click; a type starts with the views its properties are good for, and views that exist are never changed; Ctrl+click in the Explorer selects instead of opening in the side panel (December 25, 2026) — [docs/ui-spec.md](docs/ui-spec.md), [docs/objects.md](docs/objects.md).
- Pictures and PDFs: annotations only, and cropping a picture; shown in the middle panel as a tab, like the grid (December 23, 2026) — [docs/ui-spec.md](docs/ui-spec.md).
- Marks and crops are saved into the same picture or PDF, after the original is stored in the version history; where it cannot be stored a copy is saved, with the reason; a PDF's annotations are listed in its File object, read from the PDF, and each has a link (December 24, 2026; replaces the edited copy beside the original) — [docs/ui-spec.md](docs/ui-spec.md), [docs/attachments.md](docs/attachments.md).
- On Windows schema changes publish every file with a write-through rename; test bound 45 s Windows vs 2 s elsewhere; durability not traded for speed (December 20, 2026) — [docs/windows.md](docs/windows.md).
- Workers never commit `apps/web/public/*.wasm` (December 20, 2026) — [AGENTS.md](AGENTS.md).
- Built-in agent and MCP (one PR, December 23): the agent reaches history, Trash, tables, bases, comments, daily note, Inbox, templates, types, renames, Home, pins, Mermaid, attachments and PDF text through the calls the UI uses; a short tool set per message, the rest by group; deleting, purging and bulk changes ask in every mode. MCP refusals say what is wrong; long notes are read in parts — [docs/design/ai-workspace.md](docs/design/ai-workspace.md), [docs/mcp-http.md](docs/mcp-http.md).
- Hearth (December 25, 2026): cards move aside while one is dragged, resized or moved by keys, and leaving changes nothing; "No thanks" removes the starter offer for the vault (`starterOffer: false` in the layout); a bigger fire on desktops only, which stops when nobody is there; Month, List, Focus timer and Clock among the ready-made cards (chosen by the user), no Countdown or Sticky note — [docs/design/hearth.md](docs/design/hearth.md).
- What the AI knows (one PR, December 24): one set of help texts for the app and MCP; formula help comes from the engine; unknown arguments are refused by name. A Hearth card follows its artifact and waits for the user when a change asks for more; one click allows one action, also after a short wait in its handler; a stopped card always says why; "it works" only after `try_card` — [docs/design/ai-workspace.md](docs/design/ai-workspace.md), [docs/design/hearth.md](docs/design/hearth.md).
- CSV formulas close to Excel (user, December 25): about 150 functions, `$` and F4, references to the note's other tables and to CSV files in the same folder, Excel's errors; money, percentages, dates and times are numbers; operators in Excel's order (`-2^2` is 4). Markdown tables get none. XLSX and CSV import and export name what is lost before anything is saved and never write over a file. When cells of a CSV file move, formulas in the CSV files beside it follow, with one Undo for all (user, December 25). CSV tables have a lazy module of their own (`pkm_tables.wasm`), so no size cap was raised; the cap of `pkm_sheets.wasm` went down — [docs/table-formulas.md](docs/table-formulas.md).
- AI agents, skills, calmer chat (one PR, December 25): always one agent, "Frosty", and any number more with own name, instructions, provider, model and memory; agents and memory sync, connection and key stay on the device (the connection syncs since December 26, see below); `/shorten`, `/translate`, `/meeting notes`, `/summarize`, `/sources` ready made and editable; the chat does not jump and says what it is doing; Mermaid in answers; one corner menu on artifacts; no "Agent work" board, "Needs you" in the list and counted on the AI buttons instead — [AI workspace](docs/design/ai-workspace.md).
- AI and its settings (one PR, December 26): a skill or question about selected text may change only that text, enforced in code; one list of agents, the outside ones without instructions or model fields; provider, address and model sync, the key never, and each device asks "Use this here?" before anything goes to a synced address and again when the address changes; a finished turn folds into one line, errors and open questions never; Settings → Sync and → AI each open with three choices (Frostflake sync and Frostflake AI are Planned), agents, skills, connections and "When it asks" are in Settings → Workspace. The app's own chats stay on the device; only chats with outside agents sync — [docs/design/ai-workspace.md](docs/design/ai-workspace.md).
- PDF export, vault export and quick capture (one PR, December 26): of two ways to a PDF, the browser's own print engine (a print dialog, different on each platform, links and page breaks out of our hands) and our own pages with our own PDF writer, the second was chosen: one TypeScript module for web, Linux and Android, and the file is written from the very pages of the preview. Breaks and options stay on the device, never in the note. "Export my vault" leaves out only temporary files and, by choice, the Trash; it reads the ZIP back before it says done and never prunes. A quick capture can go to another vault without opening it.

## Open now

Live short-term work is the kanban board. Verified open findings gathered from removed reports are in [docs/open-issues.md](docs/open-issues.md); the main items are the remaining UI jargon, the lossless syntax tree not yet used by editing, the missing Bases graph view and relations/rollups, 7 of 36 automatic merge corpus cases still prompting, the Windows manual checklist and macOS/iOS verification still unrun, Android folder picking and real-device checks, web server mode without visual UI, the external crypto audit, MCP folder grants, the manual vault `AGENTS.md` template, provenance fields, and no real-vault trial yet.

Open blockers and in-flight work:

- Pictures and PDFs are read and annotated in their own tab (PR #225, merged December 23); not yet tried by hand in the desktop and Android windows.
- `SECURITY.md` still has the `SECURITY-CONTACT-TODO` placeholder and GitHub private vulnerability reporting is not enabled (asked December 11, 2026; out of scope here).
- The new pairing was tried with real processes in network namespaces and two Linux app windows, not on the user's phone; the camera and the Android 17 local-network permission need a try on a real phone (December 24, 2026).
- Dictation, the tasks widget and the touch fixes of December 25 were not tried on a phone; the list is in [docs/testing/android-phone-2026-12-25.md](docs/testing/android-phone-2026-12-25.md).
- PDF export, the vault ZIP and the vault choice of quick capture were not tried on a phone: the capture screen ran under Robolectric, the two exports in a phone-sized browser and in the Linux window (December 26, 2026).
- Relay sync across two real networks is not yet tried; a public share path for Hearth cards is not designed; the Windows checklist is not run on a Windows VM; power-cut checks have not run on real storage/power cuts (December 6–12, 2026).

## What comes later

- Encrypted-vault mode with idle lock and hardware-enforced PIN limits, after the known gaps and bugs (December 14, 2026).
- The experimental Blood-language migration branch, once its compiler is released and the app is stable (December 14, 2026).
- Plainva-inspired work still open: searchable grouped Settings where not done, relations and rollups in Bases, agent access scopes and propose-only writes, tour vault and release highlights, provenance fields, Glacier UI kit, cleanup tools (December 14, 2026) — [docs/design/plainva-comparison.md](docs/design/plainva-comparison.md).
- Continue the artifact vault API slices and the one-click MCP connection design (December 12 and 14, 2026) — [docs/design/artifact-vault-api.md](docs/design/artifact-vault-api.md), [docs/design/mcp-connect.md](docs/design/mcp-connect.md).
- Before any public relay or multi-user service, close the open crypto issues and rerun the crypto and mesh review (December 12, 2026) — [docs/crypto.md](docs/crypto.md).
- Finish device coverage: Android real-device and parity work, the Windows checklist on a VM, power-cut checks on real storage and on the build desktop (December 6–10, 2026).
- Trial on a disposable, backed-up real vault is the release gate after the known gaps and bugs close (December 18, 2026).

## Known flakes

Rerun once in speed mode only when a log names one of these; a second failure is real. A check that keeps failing is fixed or switched off with a line here naming who restores it; never switch off a data-safety check or a whole job.

- `desktop_mesh_two_apps.mjs` createVault timeout.
- `desktop-rest1` and `desktop-rest3` 30 s timeouts.
- `desktop-rest2` `desktop_welcome.mjs:76` subtitle wait; `desktop_welcome.mjs:404` import wizard wait and `.welcome-vaults` wait.
- `desktop-rest1` `desktop_safety_backup.mjs:150` restore wait; IPC `current_vault` no response leading to `.welcome h1` timeout.
- `desktop-rest3` `desktop_mesh_setup.mjs` ENOENT `mesh/applied.new`, and the `desktop_mesh_setup.mjs:273` mesh timeout.
- `check-tests` `pkm-mesh-native` `processes.rs:519` `running_devices_find_each_other_on_the_local_network`.
- `web-rest2` `web_server_rotation.mjs:152`; `web-rest2` `web_fix_hearth_1214.mjs` "Quick access snow" visibility wait (fix in #160).
- `windows` timing test `repeat_calls_are_fast_and_fresh` in untouched code.
- `desktop_window.mjs` "Saved." wait after typing in an empty Daily note (once, December 23; could not be repeated in 7 window and 57 browser runs; the check now says what the window and the file held, so read that first).
- `desktop_window.mjs` typing latency p95 25 ms (bound 16, usual 4–7 ms) seen once on a slow runner.
- Infrastructure flakes needing a rerun with a written reason: apt 403, Maven Central 429, Docker Hub failures, cancelled `windows` cache post-step, GitHub 503 in `actions/checkout`.
- Fixed: `web_drafts.mjs` twoTabsMerge reload timeout and `desktop_window.mjs` draft-restart race (gate c7); the restart failure returned December 23 as a real fault (a note opened twice showed text read before its draft was restored), fixed in PR #215.

## Risks and constraints

- Safety-net slice 3 ran heavy checks with a private lock directory after another task's idle REPL held the shared slots; that rule breach is forbidden in `AGENTS.md`: heavy jobs use the shared slots only, and an idle holder is reported, not bypassed.
- Disk and load limits: the build desktop's Data disk has repeatedly approached its floor from Frostflake build output; heavy jobs use the two lock slots and the disk guard, and the server host must keep free space for Hermes state.
- Model-provider outages (OpenCode Go 429/503) stopped many Iris tasks at once on December 12 and 14; pushed work survived.
- Web module size is close to the 570,000-byte Brotli cap; new planners go into lazy modules rather than raising it.
- Automatic merge still prompts on the corpus cases left by design: same words, heading word, table cell, frontmatter key, same-line inline code/math, and delete-words versus edit; 7 of 36 corpus cases still prompt (merge algorithm 15).
- A stolen, asleep or already-unlocked device is the main security worry: OS encryption does not cover it, so encrypted-vault mode needs idle lock and a hardware-enforced PIN.
- No Mac or iPhone is available, so macOS and iOS builds and signing cannot be verified locally.

## Pointers

- [README.md](README.md) — what the app does, for people who use it.
- [docs/verification.md](docs/verification.md) — latest result per check.
- [docs/history/](docs/history/) — verbatim dated archives.
- [docs/design/README.md](docs/design/README.md) — design kit, flows and UI contract.
- [docs/format/README.md](docs/format/README.md) — agent-facing vault format contract.
- [docs/roles/README.md](docs/roles/README.md) — swarm roles and hand-offs.
- [docs/open-issues.md](docs/open-issues.md) — open findings collected from removed reports.
- [docs/releases/known-limitations.md](docs/releases/known-limitations.md) — release limitations template and current list.
