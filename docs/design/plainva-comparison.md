# Plainva comparison — ideas to adopt

Study of 2026-12-14. Documentation only: no product code changed, no Plainva source
copied into this repository. The task briefs in section 4 are for future coding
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

## 4. Ranked top 10 task briefs

Each item is self-contained and can be delegated as-is. "Gate" means the
verification the coding session must report; no item here was implemented by
this study.

### 1. Daily ZIP backup outside the vault

Goal: a complete vault ZIP written outside the vault folder, daily by default,
with retention and a manual "Back up now". Interface: a pure planner in
`crates/pkm-vault-fs` (candidate `src/backup.rs`) with source selection
(exclude `.frostflake`, `.trash`, generated state), ZIP path naming, retention
count and a completion record; host commands in desktop, web where the browser
can hold a blob, and an MCP status line. Files: `crates/pkm-vault-fs/`,
`crates/pkm-mcp/src/main.rs`, `packages/ui/src/settings.tsx`, `docs/self-hosting.md`.
Tests: retention, collision suffix, excluded folders, interrupted run keeps the
last successful timestamp, read-only vault permission failure. Gate: `scripts/check.sh`.

### 2. Agent-facing vault format contract

Goal: one document that an agent can read to edit our vault files safely, plus a
machine surface. Files: new `docs/vault-file-format.md`; pointer in
`docs/design/README.md`; `crates/pkm-mcp/src/main.rs` for a read-only
`vault_format` resource; `templates/` for a vault `AGENTS.md` template if that
directory exists, otherwise `docs/agent-skills/`. Interfaces: resource returns
the same canonical text as the doc; `detect_conventions` already supplies the
vault profile. Contents: notes, `.base`, CSV, canvas, draw and artifact fences,
hidden folders, byte patches, revision checks, unknown-key preservation. Tests:
resource text equals the committed document; a fixture vault edited from the
contract round-trips unchanged apart from the intended patch. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 3. Graph cleanup worklist

Goal: turn graph analysis into a three-tab worklist — orphans, broken links,
unlinked mentions — with preview and one-click repair. Files:
`packages/ui/src/graph*.tsx` (or the current graph component),
`crates/pkm-retrieval/src/{graph.rs,links.rs,similar.rs}`, `crates/pkm-mcp/src/main.rs`.
Interfaces: a core `cleanup_scan(vault) -> {orphans, broken_links, mentions}`
with paginated results, and planners for `create_note_at_link`, `link_mention`
that return byte patches and revisions. Tests: scripts without spaces, short
non-Latin titles, links to attachments, case-insensitive names, no-op second
run. Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 4. Conflict resolver: preserved working copy

Goal: while a conflict is pending, keep edits in a visible working copy; show a
banner; offer compare with the saved starting revision and explicit adopt, keep
both, discard and later exits. Files: `packages/ui/src/{conflict-review.tsx,pending-conflicts.tsx,conflicts.ts}`,
`crates/pkm-core/src/merge.rs`, sync host commands. Interfaces: extend the
pending-conflict record with a preserved revision and a resolve action per exit;
no conflict-copy files (recorded decision). Tests: edits after promotion, second
external change during review, restart, resolution visible on every device.
Gate: `scripts/check.sh`, `scripts/web_checks.sh`, `scripts/desktop_checks.sh`.

### 5. Import preview and honest report

Goal: source detection, preview with counts and exact destination, run inside a
new vault or one new subfolder, and a report naming skipped items. Files: new
`crates/pkm-import`, `packages/ui/src/welcome.tsx`, a new `import-wizard.tsx`,
`crates/pkm-mcp/src/main.rs`. Interfaces: `probe(source) -> {kind, counts, limits}`,
`plan_import(source, target) -> batch`, `import_report` with per-item reasons;
reuse `apply_batch` for writes. Tests: malformed archive, occupied filename,
partial run, report byte-identical on repeat probe, undo by deleting folder.
Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 6. Portable extra Base views

Goal: add board, timeline, calendar and graph render modes to saved `.base` files
without breaking Obsidian. Files: `crates/pkm-retrieval/src/bases.rs`,
`packages/ui/src/bases.tsx`, fixtures under `crates/pkm-retrieval/tests/`.
Interfaces: keep Obsidian's five top-level keys; store extras under one Frostflake
namespace; unknown view types fall back to a table; a graph view uses relation
columns as edges. Tests: Obsidian-parity fixture round trip, drag cell writes one
frontmatter field, rename/move retargets view paths, unknown keys survive.
Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 7. Relations, reverse columns and rollups

Goal: computed columns over relations between Bases, with values still living in
notes. Files: `crates/pkm-retrieval/src/{bases.rs,links.rs}`, `crates/pkm-core`,
`packages/ui/src/bases.tsx`. Interfaces: `relation` column with cardinality,
`reverseOf` and `rollup` functions (at least count, sum, average, earliest,
latest); cycle detection and empty-on-invalid-column behaviour. Tests: reverse
column updates both databases, rename and move keep links, malformed definition
leaves the file open, 10,000-note repeat view within the existing Bases budget.
Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 8. Onboarding tour and release highlights

Goal: one-click disposable tour vault, a single first-note prompt, and a
per-version highlight panel after updates. Files: `packages/ui/src/welcome.tsx`,
`apps/desktop`, `apps/web`, `crates/pkm-core` starter fixtures. Interfaces:
`create_tour_vault(parent) -> path` with pre-named folder and rollback of files
it created; highlight text read from a committed release-notes file that is not
fetched over the network. Tests: occupied folder name, partial failure rollback,
tour removed without touching real vaults, highlight shown once per version.
Gate: `scripts/check.sh`, `scripts/web_checks.sh`, `scripts/desktop_checks.sh`.

### 9. Sync visibility and mass-deletion guard

Goal: show online/offline state, queue depth and progress counts, and hold an
unusual remote delete wave for confirmation. Files: `crates/pkm-sync`,
`crates/pkm-mesh*`, `packages/ui/src/{sync-*.tsx,explorer.tsx}`,
`crates/pkm-mcp/src/main.rs`. Interfaces: a read-only sync-status snapshot
(state, pending count, progress, last error) on desktop, web and MCP; a
`confirm_deletes` gate with two-step confirmation above a configured threshold.
Tests: offline queue drains, user-confirmed deletes proceed, an empty local
folder does not silently delete the cloud copy, status never contains note text.
Gate: `scripts/check.sh`, `scripts/web_checks.sh`.

### 10. Known limitations and handbook index

Goal: publish a short, honest limitations section with each release and one
entry point to the existing docs. Files: `CHANGELOG.md` or a new `RELEASES.md`,
`docs/README.md` (create if absent), pointers from `README.md`; no product code.
Interfaces: a fixed release-note template with sections Changed, Verified, Not
verified, Known limitations; the handbook index groups existing docs by Writing,
Structure, Safety, Apps and Agents and links to `docs/vault-file-format.md`.
Tests: every link resolves, no claim without a verification reference, latest
release matches the published tag. Gate: `scripts/check.sh`.

## Rejected or deferred explicitly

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
