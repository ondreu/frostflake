# Plainva comparison — ideas to adopt

Study of 2026-12-14. Documentation only: no product code changed, no Plainva source
copied into this repository. The task briefs in section 9 are for future coding
sessions; nothing here is an implementation claim.

## Scope, sources and legal boundary

Plainva is AGPL-3.0-only, like Frostflake, but its contributions require a signed
CLA and its business option includes commercial licensing [40][41]. We studied it
as a user and as an architect: features, UX, behaviour and public documentation.
No code was transplanted, no contribution was offered, and no large excerpt of
Plainva text was copied here — only short descriptions with links.

Primary sources: the repository README [38], the English user guide under
`docs/user/en` [59][42], the machine-oriented file format reference [43][8], the
`.base` reference [48][9], the release notes and their per-release "Known
limitations" sections [58][39], the homepage [1] and the full feature list [2].
Frostflake status is cited from our [README status tables](../../README.md),
[plan.md](../../plan.md), [AGENTS.md](../../AGENTS.md) and named code paths.

Version note: the latest GitHub release is v0.9.2 (2026-12-09) [58], while the
homepage download block still names v0.8.3 [1]. The release page is the authority
for behaviour studied here.

Effort scale: **S** ≈ one or two slices within an existing crate, **M** ≈ several
slices and a UI pass, **L** ≈ a new core model plus host wiring. "Adopt" means
copy the idea with our own implementation; "adapt" means keep the valuable
behaviour but reshape it around our recorded decisions; "skip" means do not
import the feature.

## 1. Feature-by-feature table

| Plainva feature | Frostflake status (source) | Gap | Value for our users | Effort | Recommendation |
| --- | --- | --- | --- | --- | --- |
| Local-first plain Markdown vault; opens Obsidian vaults without migration [38][1] | Operational local-first; external vaults read-only until the user confirms editing, then edited in their own structure ([README](../../README.md), [AGENTS.md](../../AGENTS.md)) | None material | High | — | Skip — already a shared decision. |
| Portable `.base` over frontmatter with app extras namespaced so Obsidian still opens the file [38][43] | Bases over note properties, portable-by-decision; table, list, cards ([README, Core](../../README.md#core)), `crates/pkm-retrieval/src/bases.rs`; [plan.md](../../plan.md) | Extra view types need a namespaced render hint so portability holds | High | M | Adapt — keep Obsidian-native top-level keys; store our extras under our own key. |
| Eight `.base` views: table, list, board, calendar, gallery, timeline, pinboard, graph [51][48] | Table, list and cards in Bases; Board and Matrix in Tasks; full-panel graph ([README, Apps](../../README.md#apps)) | Calendar, timeline, gallery, pinboard and graph *as a saved Base view* | Medium | M | Adapt — board/timeline/calendar first, stored as a table view with a render hint; skip pinboard until requested. |
| Relations between databases, computed reverse columns and rollups [48][43] | Bases evaluator has no relation/rollup model (`crates/pkm-retrieval/src/bases.rs`); objects workflow exists ([README, Apps](../../README.md#apps)) | No computed cross-database columns | High for project work | L | Adapt — design our own portable contract; do not copy Plainva's YAML schema. |
| Offline queue, three-way merge and visual conflict resolver with block-level take-over [57][14] | Structured three-way merge, vault-wide pending-conflict records, conflict-review UI ([README, Sync](../../README.md#sync), `crates/pkm-core/src/merge.rs`, `packages/ui/src/conflict-review.tsx`) | Preserved working conflict copy and "compare preserved revisions" exit | High | M | Adapt — our merge is ahead; borrow the resolver's exits and banner wording. |
| Sync through storage the user already owns: WebDAV, S3, Drive, OneDrive, Dropbox; no vendor server [57][14] | Explicit decision: device-to-device mesh plus a self-hosted server that sees only ciphertext ([README, Sync](../../README.md#sync), [plan.md](../../plan.md)) | Architectural, not a missing feature | High for their users, low for ours | — | Skip — switching transport contradicts recorded decisions and would split the sync model. |
| Visible sync progress and Online/Offline status [57] | Sync engine and settings exist; no comparable "Sync 123/540" progress line | Progress and queue visibility | High | S | Adopt — surface existing engine state, no protocol change. |
| Mass-deletion protection for cloud deletes [57] | Recovery and restore exist; no guard for a bulk remote deletion | Accidental mass deletion | High | S | Adopt — confirm before applying an unusual delete wave. |
| Per-file snapshots, version history and deleted-file recovery [45][10] | Recovery store, per-note version history over server and mesh versions, Obsidian-compatible trash ([README, Core](../../README.md#core), `crates/pkm-vault-fs/src/recovery.rs`, `packages/ui/src/note-history.tsx`) | Local snapshot before *every* write, including agent writes | High | M | Adapt — extend the existing recovery path; do not build a second history store. |
| Daily ZIP backup of the whole vault outside the vault, with retention [45][10] | No vault-level ZIP backup; recovery files live with the vault | A lost or damaged vault folder has no off-folder copy | High | M | Adopt — this is the single cheapest large safety win. |
| Agent/script direct writes need Git because they skip app backups [49][43] | MCP batch writes are revision-checked, previewed and audited ([README, Apps](../../README.md#apps)) | No automatic pre-write snapshot for MCP batches | High, given our agent-centric workflow | S | Adopt — snapshot inside the batch before the winner is written. |
| Vault map, deterministic layout, orphans / broken links / unlinked mentions worklist, create-note and link actions [44][11] | Full-panel graph with local/vault scope, similarity edges; read-only `suggest_links` MCP tool ([README, Apps](../../README.md#apps), `crates/pkm-retrieval/src/graph.rs`) | No cleanup worklist or one-click repair | High | M | Adapt — reuse graph and `suggest_links`; add the worklist UI in our design language. |
| Graph time travel replaying notes by creation date [11] | Per-note version history and compare/restore ([README, Sync](../../README.md#sync)) | No vault-level replay | Medium | M | Adapt — later, behind the cleanup worklist; use our own version source. |
| Import from many apps with source detection, preview and an honest report of what could not come across [52][19] | Welcome and filename import helpers only (`packages/ui/src/welcome.tsx`, `import-names.ts`); no general importer | No preview/report-based onboarding path | High for new users | L | Adapt — start with Markdown/Keep-style sources and the report contract. |
| One-click tour vault and "Write your first note" prompt; release highlights after an update [47][1] | Welcome, recent vaults, starter content, sync join ([README, Apps](../../README.md#apps)) | No guided tour or per-version highlight | High | S | Adopt — our welcome already has the right entry points. |
| Daily notes, Inbox capture, journal entries and a unified "Today" stream [53][24] | Daily notes, Inbox, Tasks view and Daily view; carry-over without duplicates ([README, Apps](../../README.md#apps)) | One chronological day surface | Medium | M | Adapt — reuse our daily/task core; do not add a second journal format. |
| Vault-wide checkbox tasks with promotion into a task database, recurrence and natural dates [55][23] | List/Board/Matrix Tasks view, one completion planner, natural dates, query blocks ([README, Apps](../../README.md#apps)) | None material | High | — | Skip — we are ahead on task semantics. |
| Templates with placeholders, template folder and database-bound templates [54][22] | Decision: Knap, Obsidian's MIT template language, in Rust with a host filter registry ([README, Core](../../README.md#core), [docs/design/knap.md](knap.md)) | Template folder UX and database binding | High | M | Adapt — keep Knap syntax and portability; never import Plainva's placeholder grammar. |
| CSV and TSV grid formulas computed for display and never written [2] | Shared formula engine, CSV sheets and Markdown table conversion ([README, Core](../../README.md#core), `crates/pkm-formula`, [../table-formulas.md](../table-formulas.md)) | None material | High | — | Skip — parity already reached with our own format. |
| "The vault is the interface": no plugin sandbox, scripts and agents edit files directly [49][13] | Sandboxed artifact runtime with per-artifact grants, named vault bridges and a chat hook ([README, Core](../../README.md#core), [docs/design/artifacts.md](artifacts.md)) | We are deliberately stronger; their no-sandbox stance is a trade-off, not a feature | High | — | Skip the no-sandbox part; adopt the *idea* that the on-disk format is the stable API (row below). |
| Machine-oriented file format reference, golden rules, `AGENTS.md` template and MCP resource `plainva://format` [43][49][46] | Design docs and rich MCP tools exist, but no single on-disk contract for agents | No machine-readable format contract or vault agent instructions | High | S | Adopt — highest value per unit of effort in this study. |
| Read-only MCP, per-app folder grants, propose-only writes, local socket instead of a network port [46][12] | MCP is read + revision-checked write with preview and audit; hidden folders refused ([README, Apps](../../README.md#apps), `crates/pkm-mcp/src/main.rs`) | Per-app folder grants and a read-only mode | High for security-first use | M | Adapt — keep our audit and write tools; add opt-in scopes, do not remove capabilities. |
| OKF 0.2 provenance and lifecycle fields: `generated`, `verified`, `sources`, `stale_after`, `status` [56][43] | Typed objects and frontmatter editing; no provenance convention | No standard way to say where a note came from or whether it was reviewed | Medium-high for research notes | M | Adapt — a small optional field set, no automatic vault conversion. |
| CalDAV/Google/Microsoft calendars and IMAP/Graph mail capture, both experimental [26][27] | Daily/task core only; calendar connectors deferred in [plan.md](../../plan.md) | Large, and outside the current platform priority | Low now | L | Skip — revisit only after web/Android/Linux are settled. |
| Experimental encrypted workspaces [20] | End-to-end encrypted sync; read-only OS at-rest detection, no app-level file encryption ([README, Security](../../README.md#security), [../security/at-rest.md](../security/at-rest.md)) | App-level encryption is an explicit separate project | Medium | L | Skip unless requested; keep detection read-only. |
| Ten translated UI languages [38][16] | English defaults with stable i18n keys; translations are a later pass ([AGENTS.md](../../AGENTS.md)) | No translated catalogue | Medium | L | Adapt later — translation workflow, not a new string system. |
| Per-release "Known limitations" section naming what was not tested [58][39] | Dated results in `docs/verification.md` and [plan.md](../../plan.md); no user-facing limitations list | Users cannot see what is untested | High (trust) | S | Adopt — publish a short list with every release. |
| Task-grouped handbook plus a separate precise format reference [42][59] | Many excellent but scattered `docs/*.md` files | No single entry point for users or agents | High | S | Adopt — an index that links existing docs, not new long documents. |

## 2. UX and workflow ideas worth copying

These are patterns, not features to clone. Each is already grounded in the
sources above.

- **Onboarding with a safe sandbox.** One click creates a *tour vault* in a named
  new folder, with fictional content and a ten-minute path through the app; the
  folder is named before creation and a failed creation is rolled back [47]. Our
  welcome screen already offers starter content; add a tour as a disposable
  vault rather than mutating the user's first real vault [README, Apps](../../README.md#apps).
- **Conflict resolver that preserves the working copy.** While a conflict is
  unresolved, the user keeps editing a preserved copy; a banner says so; the
  comparison can show the saved starting revision and any version that changed
  outside the session; exits are explicitly adopt, keep both, discard or later
  [57][14]. Our pending-conflict records already converge vault-wide
  ([README, Sync](../../README.md#sync)); copy the *exit wording and preservation
  guarantee*, not the `.CONFLICT` sidecar convention, which our plan reserves for
  a different case.
- **Cleanup as a worklist, not a graph decoration.** Three tabs — orphans, broken
  links with "create note", and unlinked mentions with a passage preview before
  "Link" — turn the map into a maintenance tool [44]. A footer count opens the
  list directly. Our `suggest_links` MCP tool and graph give most of the analysis
  for free.
- **Time travel as a view over the vault.** A slider replays notes by creation
  date, with an honest note that a `date` field or file creation time is an
  approximation [11]. This is a *navigation* idea; version truth stays in our
  recovery and sync history.
- **Per-release Known limitations.** Each release names what ran only in tests,
  on simulated providers, or on no physical device; the 0.9.2 notes even list
  platform-specific and translation gaps [58][39]. This is cheap and directly
  increases trust in a prototype that is not used on real vaults yet
  ([README, Status](../../README.md#status)).
- **Handbook structure.** A task-grouped index ("writing", "structure", "keeping
  it", "around the notes", "the app itself") points to deep pages, and a separate
  precise file-format page is explicitly addressed to tools and agents [3][42].
  We can build that index from our existing docs rather than duplicating them.
- **File format reference as an agent contract.** Short golden rules: the note
  is the source of truth, a base is only a view; notes stay Obsidian-native;
  app extensions live under one namespace; unknown keys survive a round trip;
  UTF-8 and byte-preserving edits [43][49]. It doubles as an MCP resource and as
  the content of a vault `AGENTS.md` template — the same document for humans and
  machines.
- **Honest compatibility language.** "Opening is always safe, editing is not
  always" is a better explanation of the one-way Obsidian guarantee than a
  compatibility badge [50][38]. Our [AGENTS.md](../../AGENTS.md) already requires
  read-only first; say why in user-facing copy.
- **Import preview and report.** Detect the source, show counts, the exact
  destination, what cannot cross over and that sync will upload the result;
  write into a new vault or one new subfolder so the undo is deleting a folder
  [52]. A partial import is a completed run with a report, not a broken vault.
- **Visible guardrails.** Mass-deletion confirmation, offline state in the status
  bar, and diagnostics that refuse to include note content [57] fit our
  security-first approach without changing our sync architecture.

## 3. Where we are ahead — keep it

- **Sync architecture.** End-to-end encryption with signed membership, key
  epochs, recovery kits, device-to-device mesh, an encrypted self-hosted server
  and CMR-03 checkpoint checks ([README, Sync](../../README.md#sync)). Plainva's
  user-owned-storage sync is a different product decision; its authenticity
  guarantee comes from the provider, ours from cryptography.
- **Byte-preserving writes.** Every edit is a byte patch through a revision-checked
  path, with a lossless syntax tree under construction
  ([README, Core](../../README.md#core)). Plainva documents that a tool must
  preserve unknown keys and line endings; we enforce that in the core.
- **Merge semantics.** Structured three-way merge over lines, words, blocks and
  table cells, with vault-wide pending conflicts and deterministic no-clock
  decisions ([README, Sync](../../README.md#sync), [plan.md](../../plan.md)).
- **Agent surface.** MCP has read, search, batch writes with preview, audit,
  idempotency and a growing set of workflow tools; Plainva's MCP is read-only
  with propose-only writes ([README, Apps](../../README.md#apps), [46]).
- **Artifacts with grants.** A bounded worker, named vault bridges and per-artifact
  permissions are stronger than a vault with no sandbox
  ([docs/design/artifacts.md](artifacts.md)); keep that boundary.
- **Sheets and formulas.** CSV/TXT fences, XLSX export and a shared formula engine
  across native, WASM and MCP ([README, Core](../../README.md#core)); Plainva
  keeps Obsidian formulas in the file without computing them [48].
- **Rich local formats.** Canvas, Excalidraw, visual Mermaid, comments, Bases,
  hybrid BM25+dense retrieval and a RAG evaluation harness
  ([README, Core and Apps](../../README.md#core)).
- **Verification culture.** Nightly fuzzing of parsers and wire formats, measured
  large-vault numbers and a public verification log
  ([README, Checks](../../README.md#checks)). Plainva's "Known limitations" is a
  good complement, not a replacement.
- **Template portability decision.** Knap in Rust with conformance fixtures and
  a lazy web module ([README, Core](../../README.md#core), [docs/design/knap.md](knap.md))
  keeps templates portable without importing another placeholder grammar.

## 4. Settings inventory (a)

Plainva has no standalone "Settings" handbook page; the inventory below is reconstructed from the interface chapter of Getting Started [47] and the per-feature pages, so it covers every settings section and option the guide actually names. Its shape is two scopes — **App** (this device) and **Vault** (this vault) — plus a `Search settings` field that finds *individual* options and opens them at `page › group`, with alternative words ("dark mode" finds Mode) [47]. Our Settings model is one device-local object (`pkm-settings` in `localStorage`, commented "kept on this device, never in the vault") with four built-in sections — Appearance, Workspace, Editor, Inbox — plus host-injected `SettingsSection` entries (`packages/ui/src/settings.tsx`), and a design checklist in `docs/ui-brief.md` (historical: removed by the user in commit `de1d52f826`, cited from history, not restored). Decision key: add = new to us, adapt = reshape around our decisions, skip = do not import.

| Plainva section → options [source] | Ours today (code / doc) | Decision and why |
| --- | --- | --- |
| App → Appearance → Design: 12 theme cards, Mode light/dark/System, My theme (mood, background, accent, radius, Adopt mood, "Sync through this vault") [47] | `mode`, `theme`, `accent`, `canvas`, `shadows`; `THEMES`, `ACCENTS`, `CANVASES` in `packages/ui/src/settings.tsx`; Glacier is our default scheme | **Adapt** — keep Glacier tokens and our palettes; borrow the live mood preview, derived text contrast and "not installed / too pale" feedback. Skip their catalogue and design-sync-through-a-vault (our settings stay device-local). |
| Appearance → Fonts: Interface/Content/Code slots, Content font size 12–24 px, per-face font list that says if a face is installed [47] | `uiSize` (13/15/17), `bodySize` (14/16/18) | **Adapt** — named slots and honest "font missing" feedback are cheap; our three coarse sizes stay. |
| Appearance → Language & region: Language, Week starts on (the one vault-travelling App setting) [47] | `t()` i18n keys, English default ([AGENTS.md](../../AGENTS.md)) | **Adapt later** — translation workflow, not a new string system; put week-start on the vault side. |
| Appearance → Display: Density Comfortable/Compact, Interface zoom 80–150 % via ctrl+plus/minus [47] | `density`, `uiSize` | **Adapt** — zoom is a token-level scale; no new theme. |
| Appearance → Links & tags: links-to-notes and links-to-web styles, Colour tags derived from the tag name, nothing stored [47] | No equivalent | **Adapt** — pure CSS-token choices; colour tags fit our calm density. |
| Editor & notes: View (Default view read/live/source, open new notes in a tab), Writing (spell checking, ask before empty links), Journal (place stamp) [47] | `propertyPlacement`, `lineMode`, `relativeDates`, `daily*` | **Adapt** default view and tab choice; **skip** place stamp — silent coordinates conflict with security-first defaults. |
| Startup & behavior: Start with system, auto-open last vault, Restore window layout / On start "As you left it" vs "Empty workspace", keep running in tray, reusable welcome and release highlights, global quick capture with changeable shortcut, Hints, Widgets titles/appointments [47][53] | `desktopHome`, `phoneHome`, `welcomeSnow`, `hearthAmbient` | **Adapt** "show welcome / highlights again" and the capture opt-in; defer OS autostart and tray to desktop-only work. |
| About & diagnostics: version, update check, OS-keychain status with Stored access, performance metrics, Measure memory, Export diagnostics (no note content), Report a problem, F1 shortcuts [47][57] | No diagnostics page | **Add** — a diagnostics export that refuses note content directly matches our verification culture and our rule that exports never contain note text. |
| App → AI: Use AI on this device; Models (Add provider, a "Now: Cloud/Hybrid/Local" state line), Privacy, Without a model (search by meaning, short summaries, hints, transcript summaries), Other programs (AI apps, external agents, Siri), History and usage [60][61] | Artifacts with grants and MCP; no AI settings surface ([README](../../README.md#core)) | **Adapt** — a per-device provider/profile page with "nothing is sent until you ask"; large but the clearest example of feature-rich settings done with explicit consent. |
| App → Calendar → Reminders: appointments, lead times, all-day, due tasks, tasks without time, checkboxes with time, only-these-calendars [64] | Daily/task core; connectors deferred in [plan.md](../../plan.md) | **Skip now** — outside platform priority. |
| Phone → Navigation bar: 2–4 surfaces, eye/grip rows, everything else under Areas [70] | `phoneHome`, phone views | **Adapt** through one shared Bars & areas page (below). |
| Vault → Cloud accounts: one 5-step assistant Provider › Services › Sign in › Set up › Done; Files/Calendar/Email services, one Files account per vault, per-device sign-in, cloud folder, interval, Pause sync [57] | Sync settings injected as `SettingsSection`; E2EE mesh + ciphertext-only server ([README, Sync](../../README.md#sync)) | **Adapt** the wizard, service listing and "who refused" wording; **skip** any transport change — authenticity comes from our cryptography, not the provider. |
| Vault → Sync: queue, diagnostics, accounts on all your devices, settings-sync passphrase, mass-deletion guard [57] | Sync engine, status, pending conflicts | **Adapt** status/progress and diagnostics only; safety-net items belong to the separate running task, not this study. |
| Vault → Calendar: Meetings folder, meeting-note template, default calendar, event → note with `plainva.pim` [64] | No connector | **Skip now**; note the meeting-note pattern in section 7(c). |
| Vault → Email: Add mailbox, Rules, Out-of-office, sender/signature, snooze, spam, per-account choice [66] | No mail surface | **Skip now** — experimental there, separate project for us. |
| Vault → Notes & filing: Template folder, Inbox folder, Attachments folder, folder→template and note-type→template rules, type for new notes, Standard task database, `.base` extensions, annotations/Your name, More text files [47][55] | `inboxFolder`, `attachmentFolder`; objects give type→template and plural folder on our branch ([docs/objects.md](../../docs/objects.md)) | **Adapt** folder→template and a standard *object* for tasks; add "More text files" and "your name" only when their features arrive. This is where our objects already cover the most. |
| Vault → Daily notes & journal: folder, Obsidian date tokens (`YYYY-MM-DD dddd`), template, type for daily notes, journal heading [47][53] | `dailyFolder`, `dailyFormat`, `dailyTemplate`, `dailyOutliner`, `dailyCarryOver` | **Keep / adapt** — we already use the same tokens; add the configurable journal heading. |
| Vault → Backup & version history: ZIP on/off, destination, keep count, snapshot interval, versions per file, maximum age [45] | Recovery store and per-note history ([README, Core](../../README.md#core)) | **Skip briefing** — the safety-net task owns this; we note the gap (no off-vault ZIP) without a brief. |
| Vault → Bars & areas: five bars as one list with a visible/hidden dividing line, Save as default / Reset to default [47][70] | `workspace` section, Glacier tokens | **Adapt** — one page for desktop and phone bars; visible/hidden as a single ordered list. |
| Vault → Vault details: Rename (device-only), Export vault as ZIP, Delete vault = forget app data while the folder stays [47] | Welcome / vault profiles | **Adapt** — chiefly the copy: "the folder with your notes stays where it is". |
| Vault → Maintenance: Vault statistics, Rebuild index, OKF bundle version / overviews / convert, import from another app [56][47] | No maintenance page; our index and repair paths exist in core | **Adapt** from our own tools; skip an OKF *conversion* (see the check below), keep a previewed rebuild. |
| Vault → Security & Sharing: encrypted workspace, members, roles, slices, rekey [73] | E2EE sync with signed membership and recovery kit ([README, Security](../../README.md#security)) | **Keep ours / skip** their encrypted-workspace product; reuse their clear role wording if we ever add sharing. |
| Vault → AI in this vault: Internet, What may leave this vault, External tools (server or local program, sandbox switch), Routines (skill, days/time, catch-up, model), skill approval, Memory [60][63][61] | Per-artifact grants and named vault bridges ([docs/design/artifacts.md](artifacts.md)) | **Adapt** per-vault egress and external-tool sandbox (we are already stronger); **add** routines only as a separately scoped feature (L). |
| Search settings on both scopes, opening a page and highlighting the exact row [47][70] | Flat four-section nav | **Add** — the single highest UX value per effort in this inventory. |

**OKF check.** Our object templates already write `type:` into every created object, so the one OKF field that touches every note comes naturally [56][43]. The gaps are the optional ones: `generated` / `verified` / `sources` / `stale_after` / `status` [56], the root `index.md` version marker and folder overviews [43], and status badges. Nothing is converted or rewritten; if OKF is wanted later, it is a small optional field set on typed objects, not a vault-wide migration (contrast the earlier "adapt OKF" row in section 1).

## 5. Feature-set inventory from the user guide (b)

The earlier table in section 1 was a narrower pass. This inventory covers **every page** in `docs/user/en` (32 pages [59]); each row names the feature, our status and the decision. Availability of our features is cited from [README](../../README.md), [plan.md](../../plan.md) and the named code paths, as before.

| User-guide page [59] | Feature it documents | Frostflake status | Decision |
| --- | --- | --- | --- |
| [README [42]] | Core principles: plain files, Obsidian-safe | Shared decision ([README](../../README.md)) | Skip — already ours. |
| [Getting Started [47]] | Vault open/create, tour, three editor modes, split panes, bars | Welcome, editor, panes ([README, Apps](../../README.md#apps)) | Adapt tour and bars (sections 4, 7, 9). |
| [Notes & Markdown [54]] | Live preview, slash menu, callouts, properties, templates, images | Rich editor, Knap templates ([docs/design/knap.md](knap.md)) | Keep ours; adapt placeholder UX only. |
| [Databases .base [51]] | Eight views, relations, rollups, new entries, pinboard, cascade delete | Table/list/cards Bases, Tasks board/matrix ([README, Apps](../../README.md#apps)) | Adapt semantics (section 8); Bases views are listed by the user's UI session. |
| [Database Reference [48]] | Full `.base` key reference, field types, filters, formulas, limits | Our Bases evaluator and planners ([crates/pkm-retrieval/src/bases.rs](../../crates/pkm-retrieval/src/bases.rs)) | Adapt portable render hints; do not copy their YAML extension schema. |
| [Import [52]] | Source detection, preview, report, undo by folder | Welcome/name import only | Adapt with a report contract. |
| [OKF [56]] | 0.2 provenance, review, status, overviews, opt-in conversion | `type:` from objects; no provenance | Adapt as optional object fields; no conversion. |
| [File Format Reference [43]] | Exact on-disk contract for tools and agents | Design docs, no single agent contract | Add (top brief 1). |
| [Automation & Scripts [49]] | Files-as-API, safe read/write patterns | MCP batch writes, artifacts ([README, Apps](../../README.md#apps)) | Keep ours; adopt golden rules as a document. |
| [Backups & Versioning [45]] | Snapshots, undelete, daily external ZIP | Recovery store, per-note history | Safety-net task; no brief here. |
| [Mobile App [70]] | Phone layout, Areas, share sheet, widgets, safety net | Android target in [plan.md](../../plan.md) | Adapt layout patterns (section 7), not the whole surface. |
| [Sync Setup [57]] | Five providers, queue, conflicts, mass-delete guard, retries | E2EE mesh + self-hosted server | Keep architecture; adapt status and resolver exits. |
| [Security & Sharing [73]] | Encrypted workspaces, members, roles, slices | E2EE sync, read-only at-rest detection | Keep ours; skip encrypted workspace. |
| [Comments & Suggestions [65]] | Margin comments, suggest mode, overview, notifications | Draft/suggestion flows in our UI | Adapt the "signed suggestion" presentation. |
| [Sync Compatibility [74]] | Directly, via WebDAV, via desktop client | Own transport by decision | Skip. |
| [Google Drive BYO [68]] / [OneDrive & Dropbox BYO [71]] | Own client IDs / app keys | Not applicable to our transport | Skip. |
| [Search [72]] | Full-text operators, search by meaning, quick switcher, find & replace, tags | Hybrid BM25+dense retrieval ([README, Core](../../README.md#core)) | Keep ours; adapt the operator hints. |
| [Tasks [55]] | Vault checkboxes, standard task database, promotion, recurrence, natural dates | List/Board/Matrix, one planner, natural dates | Skip — we are ahead. |
| [AI Assistant [60]] | Providers, profiles, privacy, context, history, voice/image, routines | No AI assistant | Adapt consent model; routines are L. |
| [AI Skills [63]] | Fourteen bundled skills, approval of changed skills, test runs | Artifact grants, agent skills concept | Adapt approval-on-version-change. |
| [AI Scripts [62]] | Sandboxed scripts with tool results, approval | Artifact runtime ([docs/design/artifacts.md](artifacts.md)) | Keep ours; adapt the approval wording. |
| [AI Memory [61]] | Two memory files, rules, privacy, off switch | Hermes-style memory in our tooling | Adapt for app-level agents later. |
| [Connect AI Apps [46]] | Local socket MCP, folder grants, propose-only writes, request list | MCP read + revision-checked write with audit | Adapt opt-in scopes and read-only mode. |
| [External Agents [67]] | ACP agents started by the app, per-step approvals | Our agent surface is artifact-scoped | Adapt transparency of permission prompts; skip launching third-party agents for now. |
| [Journal [53]] | One capture field, daily note, journal view, global shortcut | Daily notes, Inbox, Daily view | Adapt the single capture field. |
| [Calendar & Tasks [64]] | CalDAV/Google/Microsoft, meeting notes, external task lists | Deferred in [plan.md](../../plan.md) | Skip now; note meeting-note pattern. |
| [Email Capture [66]] | IMAP/Graph viewer, save as note/.eml/task, rules | None | Skip — experimental and separate. |
| [Graph [44]] | Context graph, vault map, cleanup, time travel, graph-as-base | Graph, `suggest_links`, per-note history | Cleanup worklist is agreed; no new brief. Time travel: adapt later. |
| [Keyboard Shortcuts [69]] | F1 searchable shortcut sheet | Stable keys, keyboard-first ([AGENTS.md](../../AGENTS.md)) | Adapt the searchable sheet. |
| [FAQ [50]] | Honest compatibility and conflict answers | Our docs scattered | Adapt as a docs index. |

## 6. Workflows step by step (c)

Each workflow below is the Plainva path as documented, then our friction and the piece worth copying. Steps are paraphrases, not copied text.

**Capture and journal [53].** Press `Ctrl+Shift+J` (or the sidebar `＋`, palette, tray, or a system-wide shortcut) → one entry field → type text, tags and `[[links]]` with autocomplete → `Enter` saves into today's daily note, creating it from the template if absent → an "Entry saved" notice offers Undo. The same field can leave a checkbox in the journal or hand the text to Tasks. Friction for us: our Inbox, daily note and task capture are separate entry points. Copy the **one field with one key**, the parse-before-save preview used by Tasks, and Undo. Our daily core already has carry-over without duplicates ([README, Apps](../../README.md#apps)).

**Daily journal view [53].** A chronological view across all days; the desktop shows Today in the right sidebar. Ours: Daily view exists. Copy only the "Today" surface that gathers capture, tasks and calendar without inventing a second journal format.

**Tasks [55].** Checkboxes are gathered vault-wide; a capture field parses a whole sentence ("Call the dentist tomorrow 9:30") and shows its understanding before saving; a database icon promotes a checkbox into a task note (new note in the storage folder from its default template, due date from `📅`, tags copied, `source` link back, original line replaced by a wiki link); recurrence and blockers live in the note. Ours: one completion planner, List/Board/Matrix and natural dates — ahead on semantics. Copy the **parse-then-confirm** capture and the visible "what will be written" summary.

**Databases [51].** Right-click → New database (.base) → wizard asks for a data source (folders/tags, live match count) and adopts columns found in matching notes → Create. Cells write into note frontmatter; relations are `[[wiki links]]` with target database, cardinality and reverse columns; rollups compute and are never stored; `Entry` creates `{database name}_{n}` in a designated folder from a default or per-database template. Friction for us: our object type gives folder/template/base in one definition, but reverse columns, rollups and per-database template assignment are missing. Copy the **semantics** (section 8), not the wizard's schema. Bases view types themselves are handled by the user's UI session and are not briefed here.

**Import [52].** Three entrances (start screen, palette, folder context menu) → choose files or folder → source detected and named (changeable) → choose exactly one target: a new empty vault or one newly named subfolder → preview with counts, exact path, what cannot cross over, skipped entries and "sync will upload" → Start import → a report in the target folder lists every file and reason, and undo is deleting that folder. Ours: welcome and filename helpers only. Copy the **preview/report/undo contract** verbatim in spirit: a partial import is a completed run with a report.

**Sync setup [57].** Settings → vault → Cloud accounts → Connect account → Provider › Services › Sign in › Set up › Done; each service reports its own result; one Files account per vault; cloud folder asked once; local saves upload immediately, remote changes polled at an interval, offline edits queued, progress shown as "Sync 123/540", credentials in the OS keychain with per-device sign-in. Friction for us: our E2EE mesh/server pairing is a different model, but the **wizard and per-device sign-in clarity** are portable. Do not copy transport.

**Conflicts [57].** A three-way merge runs automatically; when it cannot resolve, one working copy stays open per original and edits continue into it with a banner; "Compare preserved revisions" shows the saved starting version and any version changed outside the session; exits are adopt, keep both, discard or later; a diagnostics record holds hash/line-ending/BOM facts and no note content. Ours: structured merge, vault-wide pending conflicts and conflict-review UI. Copy the **preservation guarantee and exit wording**, not the `.CONFLICT` sidecar (reserved in our plan).

**Versioning [45].** A snapshot is stored before every save (interval-limited, always on delete and before an accepted suggestion), retention by count and age, history follows renames, deleted files are restorable, plus a daily ZIP outside the vault. This is the safety-net task's scope; no brief here.

**AI and agents [60][46][67].** Device: switch AI on, add a provider, choose profiles, and nothing is sent until a question is asked; each vault separately allows internet and names what may leave it. Local MCP: `plainva-mcp` speaks over a named pipe/private socket, no network port; first connection asks which app and which folders, nothing pre-ticked; propose-only tools are a separate switch. External agents: the user installs and signs in, Plainva starts exactly the confirmed command, and each permission prompt is the agent's own words. Ours: MCP has read and audited revision-checked writes, artifacts have per-artifact grants. Copy **nothing pre-ticked, a separate write decision, per-device sign-in, and the audit list of recent requests**.

**Scripts and automation [49][62].** Plain files are the API; patterns are bulk-create notes with OKF frontmatter, scheduled note generators, atomic frontmatter sweeps that preserve unknown keys, read-only export, and link-maintenance reports; keep scripts idempotent. Ours: the same on-disk-format-as-API stance with stronger sandboxing. Copy the golden-rule document, not the no-sandbox stance.

**Calendars and mail [64][66].** Connect a provider with the same wizard, tick Calendar & tasks, pick calendars/task lists, choose a Meetings folder and template; an event's note icon creates `YYYY-MM-DD Title.md` with date/location/attendees and a tie marker; mail offers Save as note, + `.eml`, and → Task, with web images left as links so reading does not notify the sender. Ours: deferred. If this platform priority changes, the **event/meeting-note and image-neutrality patterns** are the parts worth adapting; the connectors are L and out of scope now.

## 7. UI patterns worth adapting to Glacier (d)

Described in words; Glacier means our shared tokens (color, type, spacing, radius, shadow, motion), light and dark moods, contrast, focus rings, reduced motion and 44 px touch targets from `docs/ui-brief.md` (historical). Bases view layouts themselves are the user's UI session; this section is about chrome and behaviour around them.

- **Left rail as an action rail, not a menu tree.** New Note / Folder / Base, Daily note and Settings sit at the bottom of one rail; recent and bookmarks stay above the view switch so they survive tab changes [47]. Our Glacier translation: keep actions in one narrow rail with icon + label that degrades to icon-only as the panel narrows; hide nothing that cannot be reached from the command palette.
- **Right sidebar as reorderable context sections.** Calendar, Journal, Outline, Graph, Databases, Backlinks and Properties are drag-reorderable, and sections with nothing to show do not appear at all [47]. We already have an outline/backlinks/properties panel; adopt "empty section hides itself" and one remembered global preference per note.
- **Three-step responsive collapse.** At 280 px rows sit side by side; 232–280 px puts labels above values; below 232 px the calendar drops from month to week, the panel floor is 200 px, the left panel 150 px [47]. Glacier translation: token-driven container queries, not per-component breakpoints; never let a panel become unusable.
- **Status bar as a truth surface.** Word count, sync state (Local/Online/Offline) and save state ("Saving…" / "Saved" / "Not saved — trying again"), with retry backoff and a reason on hover [47]. Our save state and sync status exist; adopt the single-line honesty and the visible retry rule.
- **Empty states that state expectations.** File tree, databases, graph, mail and tasks each say what the list expects and offer the first step; the mobile folder screen distinguishes "Reading the folder…", "Folder could not be read" (files are safe) and "This folder is empty" [47][70]. This is cheap, high-trust copy; our empty states should follow the same three-way split.
- **Settings as pages with group cards and search.** Named group cards, a search field that finds rows and highlights them in place, and a state line for service pages that are not available yet [47]. Adopt as a Glacier component sheet: nav, card, row, toggle, choice, info button, highlight.
- **Native-free dialogs and toasts.** Confirmations are themed app dialogs (destructive action in red), short notices are bottom-right toasts [47]. Our tokens already carry color/radius/shadow; adopt the two-component rule and keep `Esc` and outside-click exits.
- **Command palette and F1 shortcut sheet.** `Ctrl+P` runs actions; F1 opens a searchable shortcut overview [47][69]. Keyboard-first is in our brief; adopt the searchable sheet.
- **Phone bottom bar with Areas.** Two to four surfaces plus a fixed Areas entry; hold the bar to open the sheet; hiding never loses access [70]. Adapt to our `phoneHome` and phone views with the same "hidden is still reachable" rule.
- **Per-object `⋮`, not a global menu.** The `⋮` always means actions on the object open; app settings never hide behind it [70]. Adopt as a Glacier convention; it reduces the "where is the setting?" friction our flat nav has.

## 8. Databases vs our Objects (e)

**How Plainva defines a database.** A `.base` file *is* the schema and the view: Obsidian-Bases top-level keys hold `filters` (sources as folders/tags and conditions), `properties` (columns with display names) and `views`; Plainva-only meaning — input types, status options and colours, relations, reverse columns, rollups, storage folder, template assignment (`plainva.templateFor`), task-list binding, render mode such as board/calendar/timeline/pinboard — lives under `plainva:` sub-keys that Obsidian ignores [51][48][43]. Values are never in the `.base`: every row is a note and a cell edit writes its frontmatter; deleting the `.base` loses only the view [51]. Relations are ordinary `[[wiki links]]` in frontmatter with an optional target database, cardinality, a computed reverse column, sub-items for self-relations and board-by-relation; rollups compute count/sum/average/median/earliest/latest/percent-where and are recomputed on display, never stored [51]. New rows are `{database name}_{n}` notes in a designated storage folder, built from a default or per-database template, inheriting tag sources and simple filters so they appear immediately [51]. The app state is only `.plainva/` (search index and settings); no view config lives outside the vault [47].

**How our objects define a type.** The template note in the vault's templates folder is the definition: plain frontmatter `type:` names the type and every other plain key is a property with a preset or empty (prompted) value; a tiny `frostflake:` block carries only what plain YAML cannot say — plural (the folder), icon and a `links:` map of link targets. Property kinds are vault-wide in Obsidian's `.obsidian/types.json`; the base is derived beside the plural folder and pinned in the Objects explorer; applying a template strips the namespace block, and definition edits regenerate only their own lines ([docs/objects.md](../../docs/objects.md), [docs/design/flows/objects.md](../../docs/design/flows/objects.md) on `iris/objects-model`). No old store is read and no migration code exists.

**Honest judgement.** Plainva is more complete as a *database* product: reverse columns, rollups, sub-items, per-database templates and eight saved views are genuinely more capable, and the `.base` is a self-contained, inspectable schema. Ours is cleaner in two ways that matter more here: the definition is an ordinary note template that Obsidian itself can apply, and property kinds live in Obsidian's own `.obsidian/types.json` rather than an app-only key. Both keep values in notes and degrade gracefully in Obsidian, so Obsidian portability does not pick a winner. Where Plainva needs `plainva:` keys for relations and rollups, we can express the same semantics in `frostflake.links` plus a small render hint in the `.base`, with the same graceful degradation — a portable contract, not a copied schema.

**Recommendation: MERGE.** Keep our template-frontmatter definition, plural folder, pinned base and `.obsidian/types.json`; adopt Plainva's *relationship semantics* — relation properties with target and cardinality, editable reverse columns, non-stored rollups, sub-items, and per-type template assignment — expressed through our own keys and planners. Do not adopt their `.base` schema wholesale, their `plainva:` namespace or their wizard. The migration-free path is the one our branch already takes: only the compact definition is read, generated bases and templates are derived from it, a hand-edited base is never overwritten, and there is no compatibility reader to maintain. Gaps to note, not to migrate: no reverse/rollup model yet, no per-type template assignment in our `.base`, and the OKF fields listed in section 4 (our objects emit `type:` naturally but not provenance or status).

## 9. Ranked top 10 task briefs (revised)

Re-ranked from the user's December 14 focus: settings and feature set, workflows and Glacier UI, with the objects-vs-databases verdict applied. Briefs for the safety net, the agreed cleanup worklist and Bases view types are deliberately absent — see section 10. Each item is self-contained; "Gate" is the verification the coding session must report; none was implemented by this study.

### 1. Agent-facing vault format contract, docs index and known limitations

Goal: one canonical document an agent can read to edit our vault files safely, exposed as an MCP resource, plus one docs entry point and a short per-release limitations section. Files: new `docs/vault-file-format.md`; pointer in `docs/README.md` (create if absent) and `README.md`; `crates/pkm-mcp/src/main.rs` for a read-only `vault_format` resource; a committed release-note template instead of fetched text. Interfaces: resource text equals the committed document; `detect_conventions` supplies the vault profile; contents cover notes, `.base`, CSV, canvas/draw/artifact fences, hidden folders, byte patches, revision checks, unknown-key preservation; the index groups existing docs by Writing, Structure, Safety, Apps and Agents and links the contract; each release names Changed, Verified, Not verified, Known limitations. Tests: resource text matches the file; a fixture vault round-trips except the intended patch; every index link resolves. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 2. Searchable, grouped Settings with device / vault scopes

Goal: replace the flat four-section nav with named pages of group cards, a `Search settings` field that finds individual rows and opens them highlighted at `page › group`, and an explicit scope badge ("this device" vs "this vault"). Files: `packages/ui/src/settings.tsx`, `packages/ui/src/i18n.ts`, `docs/ui-brief.md` only if the user restores it (it was removed in history — do not resurrect it here). Interfaces: a row registry `{ id, page, group, scope, label, keywords, render }`; search matches name, hint and alternative words; a missing service row says "Appears once an account carries this service"; device-only settings stay in `localStorage`, vault-carried ones need a separate previewed decision — no silent move. Tests: "dark mode" finds Mode; a hidden service row opens Cloud accounts; no setting changes its storage scope without confirmation; reduced-motion and 44 px targets hold. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 3. Relations and rollups over objects in Bases

Goal: computed cross-object columns with values still in notes, per the section 8 merge verdict. Files: `crates/pkm-retrieval/src/{bases.rs,links.rs}`, `crates/pkm-objects`, `packages/ui/src/bases.tsx`. Interfaces: a relation property carrying target type and cardinality in `frostflake.links`; a reverse column that is editable and writes the link into the linking note; rollups (count, sum, average, earliest, latest, count/percent-where) computed on display and never stored; empty-means-empty, not zero; cycles and invalid definitions leave the column empty and the file open; sub-items for self-relations. Tests: reverse edit updates both objects; rename/move keeps links; a hand-edited `.base` is not overwritten; unknown keys survive; 10,000-note view stays in budget. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 4. Import preview and honest report

Goal: source detection, preview with counts, exact destination and named limits, run into a new vault or one new subfolder, and a report naming every skipped item. Files: new `crates/pkm-import`, `packages/ui/src/welcome.tsx`, a new `import-wizard.tsx`, `crates/pkm-mcp/src/main.rs`. Interfaces: `probe(source) -> {kind, counts, limits}`, `plan_import(source, target) -> batch`, `import_report` with per-item reasons; reuse `apply_batch`; undo is deleting the one target folder. Tests: malformed archive, occupied filename, partial run, repeat probe byte-identical, report matches the files written. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 5. Conflict resolver: preserved working copy

Goal: while a conflict is pending, keep edits in a visible working copy, show a banner, offer "compare preserved revisions" and explicit adopt / keep both / discard / later exits. Files: `packages/ui/src/{conflict-review.tsx,pending-conflicts.tsx,conflicts.ts}`, `crates/pkm-core/src/merge.rs`, sync host commands. Interfaces: extend the pending-conflict record with a preserved revision and an action per exit; no `.CONFLICT` sidecar files (recorded decision); background writes during review land in both sides where possible. Tests: edits after promotion, a second external change during review, restart, resolution visible on every device, diagnostics export free of note text. Gate: `scripts/check.sh`, `scripts/web_checks.sh`, `scripts/desktop_checks.sh`.

### 6. One capture field and a unified Today surface

Goal: a single entry point for journal entry, checkbox task or note, with a parse-before-save preview and Undo, gathered with daily and task items on one day surface. Files: `packages/ui/src/{inbox.tsx,daily-model.ts,tasks-model.ts,welcome.tsx}`, `crates/pkm-profile` template engine ([pkm-template via pkm-profile]). Interfaces: `parse_capture(text) -> {kind, date, tags, target}` shown before writing; confirmation writes through the existing daily/task planners; Undo restores the prior note bytes; no second journal format. Tests: natural dates in two languages, ambiguous time, empty input, daily note absent, Undo after restart, no duplicate carry-over. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 7. Agent access scopes and propose-only writes

Goal: make the existing MCP surface visibly consent-based: opt-in per-app folder grants, a read-only mode, and a separate "may propose changes" switch whose writes become reviewable suggestions. Files: `crates/pkm-mcp/src/main.rs`, `packages/ui/src/artifact-permissions-settings.tsx`, `packages/ui/src/settings.tsx`. Interfaces: grants per app and per vault, nothing pre-ticked; a local-socket transport with no network port (keep our host binding); read tools work when write mode is off; propose writes become suggestions with the app's name and an audit list of the newest requests (asked / declined / refused). Tests: denied app refused, grant does not imply write, suggestion accepted and declined, audit never contains note text, revoke takes effect on the next request. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 8. Disposable tour vault and release highlights

Goal: one-click tour in a pre-named folder with rollback, one first-note prompt, and a per-version highlight panel recallable from Settings. Files: `packages/ui/src/welcome.tsx`, `apps/desktop`, `apps/web`, `crates/pkm-core` starter fixtures. Interfaces: `create_tour_vault(parent) -> path` with pre-named folder and rollback of files it created; highlight text read from a committed file; "show welcome / highlights again" rows in Startup & behavior. Tests: occupied folder name, partial failure rollback, tour removal never touches real vaults, highlight once per version. Gate: `scripts/check.sh`, `scripts/web_checks.sh`, `scripts/desktop_checks.sh`.

### 9. Optional object-native provenance fields

Goal: let typed objects carry OKF-style provenance and review state without converting or rewriting existing notes. Files: `crates/pkm-objects`, `crates/pkm-vault-fs`, `packages/ui/src/settings.tsx` (one opt-in toggle), `docs/objects.md` on the objects-model branch. Interfaces: optional `generated`, `verified`, `sources`, `stale_after`, `status` as ordinary property lines defined in the template's plain frontmatter; kinds from `.obsidian/types.json`; no root `index.md` version marker and no folder-overview generator in this brief; no automatic backfill. Tests: unknown fields survive a round trip, a hand-edited template keeps its bytes, no existing note changes when the toggle is off, stale badge follows `stale_after`. Gate: `scripts/check.sh`.

### 10. Glacier UI kit: adaptive panels, empty states and dialogs

Goal: one component sheet for the chrome patterns of section 7, driven by our tokens, with no new Bases view types. Files: `packages/ui/src/` component set, `packages/ui/src/theme.ts` tokens, `docs/ui-brief.md` only if restored by the user. Interfaces: container-query panel with three named widths and hard floors; empty-state component with loading / failed / genuinely-empty messages; themed confirm dialog with a red destructive action and bottom-right toast; settings nav/card/row/choice/toggle; keyboard focus, reduced motion and 44 px targets as tokens. Tests: desktop and phone widths, light and dark, no text clipping at the floor, screen-reader names present, no view-type changes. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.


## 10. Rejected or deferred explicitly

- Bases view types (board, calendar, timeline, gallery, graph, pinboard): the user's own UI session handles them; listed in sections 1, 5 and 7, not briefed here.
- Safety net (off-vault ZIP, snapshots, version history, mass-deletion guard): a separate running task, `frostflake-safety-net`; gaps noted in sections 4 and 6, not briefed here.
- Graph cleanup worklist: agreed; no new brief.
- Changing the sync transport to user-owned cloud storage, or adding a second
  sync model: conflicts with recorded decisions ([plan.md](../../plan.md)).
- Importing Plainva's OKF conversion, placeholder grammar, `.CONFLICT` sidecars,
  or its YAML extension keys: portability and our own format decisions win.
- Dropping the artifact sandbox to match "the vault is the interface": our
  scoped-vault API is a deliberate safety property.
- App-level encrypted vaults, CalDAV and mail capture: separate projects with
  their own risk and review requirements.

## Sources

[1] https://plainva.com
[2] https://plainva.com/features
[3] https://plainva.com/docs
[8] https://plainva.com/docs/file-format-reference
[9] https://plainva.com/docs/base-reference
[10] https://plainva.com/docs/backups-and-versioning
[11] https://plainva.com/docs/graph
[12] https://plainva.com/docs/connect-ai-apps
[13] https://plainva.com/docs/automation-and-scripts
[14] https://plainva.com/docs/sync-setup
[16] https://plainva.com/docs/getting-started
[19] https://plainva.com/docs/import
[20] https://plainva.com/docs/security-and-sharing
[22] https://plainva.com/docs/notes-and-markdown
[23] https://plainva.com/docs/tasks
[24] https://plainva.com/docs/journal
[26] https://plainva.com/docs/calendar-and-tasks
[27] https://plainva.com/docs/email-capture
[38] https://github.com/plainva/plainva/blob/main/README.md
[39] https://github.com/plainva/plainva/blob/main/CHANGELOG.md
[40] https://github.com/plainva/plainva/blob/main/CLA.md
[41] https://github.com/plainva/plainva/blob/main/CONTRIBUTING.md
[42] https://github.com/plainva/plainva/blob/main/docs/user/en/README.md
[43] https://github.com/plainva/plainva/blob/main/docs/user/en/File_Format_Reference.md
[44] https://github.com/plainva/plainva/blob/main/docs/user/en/Graph.md
[45] https://github.com/plainva/plainva/blob/main/docs/user/en/Backups_and_Versioning.md
[46] https://github.com/plainva/plainva/blob/main/docs/user/en/Connect_AI_Apps.md
[47] https://github.com/plainva/plainva/blob/main/docs/user/en/Getting_Started.md
[48] https://github.com/plainva/plainva/blob/main/docs/user/en/Base_Reference.md
[49] https://github.com/plainva/plainva/blob/main/docs/user/en/Automation_and_Scripts.md
[50] https://github.com/plainva/plainva/blob/main/docs/user/en/FAQ.md
[51] https://github.com/plainva/plainva/blob/main/docs/user/en/Databases_Base.md
[52] https://github.com/plainva/plainva/blob/main/docs/user/en/Import.md
[53] https://github.com/plainva/plainva/blob/main/docs/user/en/Journal.md
[54] https://github.com/plainva/plainva/blob/main/docs/user/en/Notes_and_Markdown.md
[55] https://github.com/plainva/plainva/blob/main/docs/user/en/Tasks.md
[56] https://github.com/plainva/plainva/blob/main/docs/user/en/OKF.md
[57] https://github.com/plainva/plainva/blob/main/docs/user/en/Sync_Setup.md
[58] https://github.com/plainva/plainva/releases/tag/v0.9.2
[59] https://github.com/plainva/plainva/tree/main/docs/user/en
[60] https://github.com/plainva/plainva/blob/main/docs/user/en/AI_Assistant.md
[61] https://github.com/plainva/plainva/blob/main/docs/user/en/AI_Memory.md
[62] https://github.com/plainva/plainva/blob/main/docs/user/en/AI_Scripts.md
[63] https://github.com/plainva/plainva/blob/main/docs/user/en/AI_Skills.md
[64] https://github.com/plainva/plainva/blob/main/docs/user/en/Calendar_and_Tasks.md
[65] https://github.com/plainva/plainva/blob/main/docs/user/en/Comments_and_Suggestions.md
[66] https://github.com/plainva/plainva/blob/main/docs/user/en/Email_Capture.md
[67] https://github.com/plainva/plainva/blob/main/docs/user/en/External_Agents.md
[68] https://github.com/plainva/plainva/blob/main/docs/user/en/Google_Drive_BYO_Guide.md
[69] https://github.com/plainva/plainva/blob/main/docs/user/en/Keyboard_Shortcuts.md
[70] https://github.com/plainva/plainva/blob/main/docs/user/en/Mobile_App.md
[71] https://github.com/plainva/plainva/blob/main/docs/user/en/OneDrive_and_Dropbox_BYO_Guide.md
[72] https://github.com/plainva/plainva/blob/main/docs/user/en/Search.md
[73] https://github.com/plainva/plainva/blob/main/docs/user/en/Security_and_Sharing.md
[74] https://github.com/plainva/plainva/blob/main/docs/user/en/Sync_Compatibility.md
