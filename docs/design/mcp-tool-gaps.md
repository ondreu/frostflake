# MCP tool gaps: what Frostflake's agent interface is missing

Audit date: 2026-12-12. Baseline: `origin/main` at `7bf1c3d8` ("Plan: AI write modes,
confirm before apply by default"). Sources for the inventory are
`crates/pkm-mcp/src/main.rs` and `scripts/smoke_mcp.py` on that commit. Every
external product fact below carries its URL; Frostflake facts cite the repo file
or commit that states them.

How to read the tables. Scope: **R** = read-only (`read_only_hint = true`),
**W** = write, **W!** = write with `destructive_hint = true`. "Preview" means the
tool itself previews or has a paired preview/dry-run path today. "Audit" means the
write is recorded in the audit log (`PKM_AUDIT_LOG`, `FileAuditLog`, one line of
reason required by most write tools; see `crates/pkm-mcp/src/main.rs`) — reads are
never audited. Write modes referenced below are the planned three-mode setting
(read-only / confirm-before-apply / undo-instead-of-confirm; confirm is the default)
in `plan.md` line 134 and `docs/design/mcp-connect.md` on `iris/mcp-connect-design`.

## 1. Inventory: the 53 tools `pkm-mcp` exposes today

Tools are registered with rmcp `#[tool]` / `#[tool_router]`; `Server::new` removes
routes by capability (no sync replica -> no sync/history tools; `!allow_write` ->
no edit tools; `!allow_write || !vault.can_batch()` -> no `apply_batch`,
`create_note`, `capture`, `add_task`, `create_object`, `create_drawing`,
`edit_drawing`; `!allow_write || !vault.can_recover()` -> no recovery tools).
`scripts/smoke_mcp.py` exercises the same names over stdio and HTTP.

| Tool | Scope | Preview | Audit | Purpose (one line) |
|---|---|---|---|---|
| `sync_status` | R | n/a | no | Sync state with other devices: state, pending count, last sync/session times. Removed without a sync replica. |
| `list_sync_conflicts` | R | n/a | no | Conflicts in the readable vault; `pending` = one record per note whose two versions cannot merge. |
| `list_pending_conflicts` | R | n/a | no | Only the pending-conflict records (no legacy copies), same shape. |
| `list_note_versions` | R | n/a | no | A note's retained versions in sync history, newest first (revision = plaintext hash). |
| `read_note_version` | R | n/a | no | One retained version by revision: exact source text. |
| `resolve_pending_conflict` | W | no | yes | `keep_shown` / `keep_other` / `keep_both` at a path, revision-checked. Write-gated; removed without sync. |
| `vault_access` | R | n/a | no | What this client may do: read/write folders (null = whole vault), `can_write`, `can_batch`, `audited`. |
| `detect_conventions` | R | n/a | no | Detects daily-note folder/format/template, tag and property conventions; writes nothing. |
| `read_note` | R | n/a | no | Exact Markdown source + revision (also raw `.csv`, `.canvas`, `.base` text). |
| `search` | R | n/a | no | Passage search by meaning (dense) and words (BM25), diacritic-insensitive; filters folder/tags/tag_match/note_type/properties/dates. |
| `similar_pairs` | R | n/a | no | Top similar-note pairs (TF-IDF cosine >= 0.30) for graph edges. |
| `list_notes` | R | n/a | no | Direct children of a folder: subfolders first, notes with title/revision/size/updated/archived; saved bases listed as kind. |
| `list_tasks` | R | n/a | no | Checkbox tasks vault-wide, sorted by due date/path/position; task = line carrying the global filter tag. |
| `query_tasks` | R | n/a | no | Runs one Obsidian Tasks query block over the vault's tasks with the shared core. |
| `task_filter` | R | n/a | no | The global task filter tag (`.frostflake/tasks.json`, default `#task`). |
| `add_task` | W | via batch | yes | Adds a task line; no target -> today's daily note (created via daily path). Batch-gated. |
| `daily_note` | W | no | yes* | Opens (creates if missing) the daily note for `YYYY-MM-DD`; respects detected/pinned settings. *Creates through the write path. |
| `list_daily_notes` | R | n/a | no | Daily notes of the configured folder/format, newest first, paginated. |
| `query_base` | R | n/a | no | Evaluates a `.base` file (or automatic base): typed rows, groups, views, offset paging. |
| `resolve_citation` | R | n/a | no | Verifies a search citation against the current note; exact excerpt or stale status. |
| `preview_batch` | R | is the preview | no | Validates an `apply_batch` request; per item `would_apply` with exact byte ranges/replacements, or `rejected`. |
| `apply_batch` | W! | previewed separately | yes | Applies 1-6 ordered operations (edit/create/move/...); move must be alone and carry exactly the previewed link updates, else `links_changed`. |
| `list_note_types` | R | n/a | no | Vault-profile note types: folder/name patterns, properties + defaults, required keys, profile hash. |
| `create_note` | W | `dry_run` | yes | Single-item wrapper over the batch `create_note` kind; profile-placed, collision = error not suffix. Batch-gated. |
| `capture` | W | via batch | yes | Quick capture to `Inbox/<title>.md` with `title`/`inbox`/`created` frontmatter. Batch-gated. |
| `read_drawing` | R | n/a | no | Excalidraw drawing (`*.excalidraw.md` or `.excalidraw`): revision + elements. |
| `create_drawing` | W | no | yes | Creates a drawing at a `*.excalidraw.md` path from typed elements. Batch-gated. |
| `edit_drawing` | W! | no | yes | Ordered all-or-nothing element ops (add/update/...). Batch-gated. |
| `list_object_types` | R | n/a | no | Object types from `.frostflake/types.json` (name/icon/folder/patterns/template). |
| `create_object` | W | no | yes | Creates a typed object note planned by the shared core. Batch-gated. |
| `list_recoveries` | R | n/a | no | Saved recovery records (Linux test-vault mode only). |
| `read_recovery` | R | n/a | no | Live/proposed/displaced versions for a recovery ID. |
| `acknowledge_recovery` | W | n/a | yes | Acknowledges shown versions by `review_revision`; preserves files. |
| `prune_recovery` | W! | `dry_run` default | yes | Removes old applied/acknowledged recoveries past quiet days; notes never touched. |
| `edit_note` | W! | no | yes | Replaces UTF-8 byte ranges (single or multi-patch, sorted non-overlapping) in a Markdown note. |
| `read_mermaid` | R | n/a | no | One Mermaid diagram as a typed model (flowchart nodes/edges/subgraphs; sequence kinds). |
| `edit_mermaid` | W! | no | yes | Ordered all-or-nothing ops as minimal byte patches inside the fence only. |
| `edit_canvas_card` | W! | no | yes | Moves/resizes one `.canvas` card or sets its text. |
| `change_canvas` | W! | no | yes | Ordered canvas ops as one edit (JSON Canvas 1.0). |
| `list_comments` | R | n/a | no | Obsidian `%%...%%` comments with text, byte range, anchor range. |
| `add_comment` | W | no | yes | Adds a range comment (`%%>%%` marker + `%%text%%`) invisible to other editors. |
| `edit_comment` | W | no | yes | Replaces one comment's text. |
| `remove_comment` | W! | no | yes | Removes a comment + marker, keeps annotated text. |
| `read_sheet` | R | n/a | no | `.csv` sheet as typed rows/cells, paged (100 default, 500 max per page). |
| `set_cell` | W! | no | yes | Sets one CSV cell (row 0 = header); quotes as needed. |
| `recalculate_table` | W | no | yes | Recalculates Markdown-table formula cells (`value %% =FORMULA %%`). |
| `edit_table` | W | no | yes | One structural table op (set_cell/move row/...) as one planned byte patch. |
| `list_tags` | R | n/a | no | Tag tree (`#a/b/c` nests); inline + frontmatter (`tags`/`tag`). |
| `list_pinned` | R | n/a | no | Sidebar pin list from `.frostflake/pinned.json` (synced), with `missing` flags. |
| `pin_note` | W | no | yes | Pins a note (must exist) at a position; duplicate reported. |
| `unpin_note` | W | no | yes | Unpins; `expected_revision` guards races. |
| `delete_note` | W! | no | yes | Deletes a note/sheet/canvas/base/drawing at `expected_revision`; inbound links break and are listed. |
| `rename_tag` | W! | no | yes | Renames a tag subtree or merges into an existing tag, inline + frontmatter, in read scope. |

Notable by their absence from the router (mentioned only inside other tools'
descriptions): there is no standalone `set_frontmatter` tool (frontmatter is changed
via an `apply_batch` `set_frontmatter` item or a CSV `set_cell`), no `backlinks` /
`links` / `unresolved` / `orphans` tool (`query_base` surfaces `file.links`/
`file.backlinks` columns, and `read_note` returns the note's own links), no
`move_note`/`rename_note` tool (move exists only as a lone `apply_batch` item with
previewed link updates), no `append/prepend` tool, and no chat tools yet
(`.frostflake/chats/` + list/read/append-reply tools are planned in `plan.md:134`,
blocked by the SECRET-01 dot-folder refusal). `scripts/smoke_mcp.py` covers these
names; tools removed by gating simply do not appear in `tools/list`.

Strengths to keep: byte-exact edits (`edit_note`, `edit_mermaid`, table ops),
revision checks everywhere, `preview_batch`/`apply_batch` with idempotency and
scoped link updates, three-way/sync conflict records with `keep_both`, version
history reads, recovery records, typed creates, Bases evaluation identical to the
apps, and read/write scopes per client (`vault_access`).

## 2. What people do with an agent over notes (and what peers ship)

Comparable surfaces checked 2026-12-12 (each fact cites its source):

- **Obsidian CLI wrapper, 54 tools** — file CRUD + append/prepend, search + context
  search, daily notes, tasks, tags, properties (list/set/remove/read), backlinks,
  links, unresolved, orphans, deadends, outline, templates list, bookmarks,
  wordcount, plugins, workspaces, Bases (list/create item/query), diff/history.
  Requires the running desktop app. <https://github.com/Storks/obsidian-mcp>
- **Obsidian Local REST API + built-in MCP** — full CRUD incl. binary files, surgical
  PATCH by heading/block/frontmatter key (append/prepend/replace/delete/move),
  full-text + JsonLogic structured search, SSE vault events, active-file access,
  command list/execute, tags with counts, open-in-UI; config dir refused by default
  (40321 / GHSA-66m9-r757-qvq7). <https://github.com/coddingtonbear/obsidian-local-rest-api>
- **Tana (local + hosted MCP)** — read: `list_workspaces`, `search_nodes`,
  `read_node`, `get_children`, `list_tags`, `get_tag_schema`; write: `import_tana_paste`,
  `tag`, `set_field_option`, `set_field_content`, `create_tag`, `add_field_to_tag`,
  `set_tag_checkbox`, `check_node`/`uncheck_node`, `trash_node`,
  `get_or_create_calendar_node`, `edit_node`. <https://tana.inc/docs/local-api-mcp>
- **Capacities (official remote MCP)** — hosted at `https://api.capacities.io/mcp`,
  ~10 tools incl. search, `getObjectContent`, `createPage`, `createTask`; plus
  community servers add `list_spaces`, `save_weblink`, `save_to_daily_note`,
  `read_object_content`. <https://github.com/andypduk/Hermes-Capacities>
  <https://lobehub.com/ja/mcp/im-hal-9k-capacities-mcp>
- **Notion (official MCP)** — search, fetch, create/update pages and databases,
  comments (`create_comment` etc.). <https://mcp.so/server/notion-mcp-server>
- **Logseq MCP** — `list_graphs`, `list_pages`, `get_page_content`, search,
  `create_page` (7 tools in one server; block-level CRUD in another:
  journal/page/block tools). <https://mcp.so/servers/mcp-logseq-server>
  <https://glama.ai/mcp/servers/software-park/logseq-mcp>
- **Reflect MCP** — create notes, save links, append to daily notes, graph
  management over the Reflect API. <https://github.com/adstastic/reflect-mcp>
- **Zotero MCP (25 tools / 11 semantic)** — item CRUD, DOI import, attachments
  (import/link file/link URL), PDF/MD/TXT sidecars + OCR, child notes, collections,
  tag rename/merge/delete, duplicates, BibTeX export.
  <https://github.com/Xpropel/zotero-mcp> <https://www.npmjs.com/package/zotero-mcp>
- **Readwise MCP (profiles)** — highlights CRUD/search/export, daily review,
  Reader documents (list/get/search, save URL, update metadata), video transcripts
  + playback position, tag management, destructive profile kept separate.
  <https://github.com/rhuss/mcp-readwise-server>
- **Community Obsidian MCP (REST-based)** — vault/graph/search + GitHub tools;
  semantic search variants exist. <https://www.npmjs.com/package/%40connorbritain/obsidian-mcp-server>

Gap themes those surfaces expose that Frostflake lacks today (detail in section 4):
graph hygiene (backlinks/links/unresolved/orphans/deadends as first-class reads),
outline/structure, property CRUD + validation, heading/block-addressed patching as a
named tool (Frostflake has byte ranges instead), append/prepend ergonomics, daily-note
append + periodic notes, command execution / open-in-UI (app-bound, likely out of scope),
templates listing/application, bookmarks (Frostflake has pins — close), word/reading
stats, version diff (Frostflake can read both versions but has no diff tool),
URL clipping with metadata, voice/transcript attach, task lifecycle edits
(complete/reschedule/recur — Frostflake reads tasks well but only adds them),
weekly review / overdue digests, spaced-repetition decks, literature notes
(Zotero-style DOI import + attachment sidecars + OCR), highlights import (Readwise-style),
saved searches, change digests ("what changed since X / what did I write about Y"),
link suggestions and unlinked-mention repair, duplicate detection/merge, and
refactors (split note, extract section, rename heading with link updates, move block).

## 3. Hidden gems only Frostflake's design makes possible

These need no new storage; they compose what already exists (lossless syntax tree,
stable block/byte addressing, three-way merge, version history, pending conflicts,
audit log, batch preview/journal, sync/mesh state, convention detection, table
formulas, typed Mermaid/canvas/drawing models, planned confirm/undo write modes,
planned `.frostflake/chats/`). A plain-file MCP (Obsidian REST/CLI wrappers above)
cannot do most of them because it has no revisions, no merge, no journal, and no
preview contract.

1. **Byte-exact, block-addressed agent edits.** `edit_note` byte patches +
   `read_mermaid`/`edit_mermaid` minimal fence patches + `edit_table` one-patch ops
   already preserve BOM/CRLF/comments outside the patch. A `block`-addressed tool
   (stable block ids from the syntax tree) lets an agent move/edit one block with a
   proof that nothing else changed — impossible over a REST PATCH that rewrites the file.
2. **Edits that merge with concurrent user edits.** Three-way merge (sync auto-merge,
   `docs/sync-auto-merge.md`) + revision-checked writes mean an agent edit planned on
   revision N can land on N+1 when the user typed meanwhile, or report a precise
   conflict instead of clobbering. Plain-file servers last-write-wins.
3. **"Show me what you changed / undo that."** The audit log (client id, reason, no note
   text) + batch journal + version history compose into `explain_change` / `undo_batch`:
   the agent narrates its own past writes and reverses a batch as one new batch.
   No Obsidian MCP peer exposes its own write history (`obsidian_diff`/`history` are
   file versions, not agent actions). <https://github.com/Storks/obsidian-mcp>
4. **Conflict resolution as a conversation.** `list_pending_conflicts` +
   `resolve_pending_conflict(keep_both)` keep both texts one version apart with no
   `... 1.md` copy files. A tool that shows both sides side-by-side to the user and
   applies a chosen merge (keep_show/keep_other/keep_both/merge-patch) is uniquely
   safe here.
5. **One reviewed multi-file refactor.** `preview_batch` returns exact byte ranges for
   every item (incl. move link updates); `apply_batch` refuses to apply unpreviewed
   link edits (`links_changed`). Rename-heading-with-link-updates, tag renames, and
   note moves become a single confirmable change set — peers apply per-file.
6. **"What changed since I last looked?"** Version history (`list_note_versions`/
   `read_note_version`) + sync state (`sync_status`, mesh last-write times) compose
   into a per-device change digest: notes changed since a revision/date, by whom
   (device), with diffs. Requires no new index — history already retains revisions.
7. **Mesh/sync-aware reads.** `sync_status` + mesh status (`this_device`,
   `members`, `pending`, `last_mesh_write_at`) let the agent say "edited on your
   phone 2 min ago, not yet on desktop" and wait/retry precisely instead of guessing.
8. **Convention-respecting writes anywhere.** `detect_conventions` + profile types
   (`list_note_types`) mean capture/create/task tools land in the vault's own
   folders/formats/templates without the agent hard-coding paths — a gem for
   imported Obsidian vaults (daily-notes.json, Periodic Notes, Tasks, Bases).
9. **Table formulas the agent can recompute.** `recalculate_table` evaluates the
   `value %% =FORMULA %%` cells in the shared core; a `query_table`/`explain_cell`
   tool can show inputs -> formula -> result, which CSV-only peers cannot.
10. **Typed diagram/canvas/drawing models.** `read_mermaid`/`edit_mermaid`,
    `change_canvas`, `read_drawing`/`edit_drawing` operate on models, not text
    blobs: "add a decision node between A and B" patches only the fence/element,
    leaving surrounding prose byte-identical.
11. **Chats as vault files.** Planned `.frostflake/chats/` with dedicated MCP tools
    (list/read/append-reply; generic tools refuse dot-folders per SECRET-01) makes
    agent conversations sync end-to-end encrypted like notes and reviewable offline
    — no peer stores the conversation in the vault itself. (`plan.md:134`)
12. **Confirm-before-apply / undo write modes.** The planned three-mode setting (default
    confirm) turns every write tool into preview-then-apply by construction, and undo
    mode needs only the journal + audit log. Peers rely on the client's permission
    prompt per call. (`plan.md:134`, `docs/design/mcp-connect.md`)

## 4. Proposed tools

Legend: R/W; write mode = which of the three modes it needs (read-only clients never
see W tools); effort S/M/L; value 1 (nice) - 3 (core daily workflow); "Core?" = needs
new core (non-MCP) work. Privacy: scopes still apply; notes containing secrets should
stay behind read-scope and never leave the device except to the user's chosen agent.

| # | Tool | Purpose | In -> Out (sketch) | R/W, mode | Privacy | Effort | Value | Core? |
|---|---|---|---|---|---|---|---|---|
| 1 | `backlinks` | Who links to a note (incoming/outgoing/unresolved) | `path, kind? -> [{path, anchor, byte range}]`; `kind=unresolved` lists broken targets | R | scope-filtered like search | S | 3 | no (index exists for Bases `file.links`) |
| 2 | `outline` | Note structure: headings, blocks, frontmatter keys | `path -> [{level,title,byte range,block_id?}]` | R | same | S | 3 | no |
| 3 | `diff_versions` | Diff two revisions or revision vs current | `path, rev_a, rev_b? -> unified diff + changed blocks` | R | same | S | 3 | no (uses history reads) |
| 4 | `changes_since` | Digest of what changed since a date/revision | `since_iso\|revision, folder? -> [{path, device?, revs, summary}]` | R | scope-filtered; device names ok | M | 3 | partial (needs per-revision time/device, history has it) |
| 5 | `orphans_deadends` | Graph hygiene: no incoming / no outgoing / unresolved | `kind -> [paths with counts]` | R | same | S | 3 | no |
| 6 | `set_frontmatter` | Standalone property set/remove (today batch-item only) | `path, key, value\|remove, expected_revision -> new revision (one byte patch)` | W, confirm/undo | write-scope; audit w/o text | S | 3 | no (core op exists) |
| 7 | `validate_properties` | Schema check against profile/note-type required keys + types | `path\|paths -> [{path, missing[], wrong_type[], unknown[]}]` | R | same | M | 2 | partial (type rules in profile) |
| 8 | `append_to_note` | Append/prepend markdown to a note/heading safely | `path, text, target=heading?\|end\|after_frontmatter -> new revision` | W, confirm/undo | write-scope | S | 3 | no (block patch in core) |
| 9 | `extract_section` | Move a heading section (or block range) to a new/existing note | `path, heading\|block_range, target_path, link_back? -> both revisions + link patch` | W, confirm (batch) | write-scope both ends | M | 3 | partial (needs block addressing) |
| 10 | `split_note` | Split a note at heading(s) into new notes, links updated | `path, at_headings[], folder -> preview_batch-shaped plan` | W, confirm (batch) | write-scope | M | 2 | partial |
| 11 | `rename_heading` | Rename a heading + update `[[Note#Old]]` links vault-wide | `path, old, new -> preview with every link patch` | W, confirm (batch) | write-scope; outside-scope links block | M | 3 | partial (link index pals) |
| 12 | `move_block` | Move one block within/across notes by stable id | `path, block_id, to_path\|to_block -> preview + apply` | W, confirm | write-scope | M | 2 | partial (block ids) |
| 13 | `suggest_links` | Suggest links for a note's terms + unlinked mentions | `path -> [{mention, candidate, score, byte range}]` | R (apply via batch) | same | M | 3 | partial (uses search/similar) |
| 14 | `merge_duplicates` | Merge duplicate notes: fold content + retarget links | `keep_path, drop_path -> batch plan (append blocks, retarget, delete)` | W, confirm (batch) | write-scope | L | 2 | partial |
| 15 | `similar_notes` (per-note) | "Notes like this one" (today: global pairs only) | `path, limit -> [{path, score}]` | R | same | S | 2 | no (TF-IDF exists) |
| 16 | `weekly_review` | Tasks done/overdue/recurring + notes touched, as one digest | `week_iso? -> task lists + changed notes + open loops` | R | scope-filtered | M | 3 | partial (recurrence rules) |
| 17 | `complete_task` | Check off / reschedule / set due on a task line | `path, line\|task_id, done\|due\|recur -> new revision` | W, undo ok | write-scope | M | 3 | partial (Tasks semantics in core for query) |
| 18 | `clip_url` | Capture a URL with title/author/date/metadata into inbox note | `url, folder? -> created note path` (fetch on agent side or MCP-side opt-in) | W, confirm | URL leaves device if MCP fetches; prefer agent-side fetch | M | 3 | no (capture exists) |
| 19 | `attach_transcript` | Attach a voice transcript (text + timing) to a daily/project note | `path?, transcript, source -> note/appended section` | W, confirm | audio/transcript sensitive; scope + no-audit-text | M | 2 | no |
| 20 | `import_highlights` | Import Readwise/highlights file (JSON/CSV) as notes | `file_ref, format -> N notes + links to sources` | W, confirm (batch) | write-scope | M | 2 | no |
| 21 | `literature_note` | DOI/ISBN -> citation note + attachment sidecar (Zotero-style) | `doi, library? -> note + pdf/md sidecar paths` | W, confirm | DOI lookup leaves device (Crossref); allowlist | L | 2 | yes (metadata + files) |
| 22 | `attach_pdf_text` | Extract PDF text/OCR as a sidecar note linked to source | `path.pdf -> sidecar .md path + pages` | W, confirm | PDFs sensitive; scope | L | 2 | yes (extractor) |
| 23 | `flashcards_due` | Spaced-repetition due cards from `Q::/A::` or block refs | `deck? -> [{card, due, path, block}]` | R | same | M | 2 | partial (no SR state yet) |
| 24 | `saved_search` | Named searches (query + filters) the agent can re-run | `name -> run: hits like search` (CRUD on vault config) | R/W config | same | M | 2 | partial (config storage) |
| 25 | `explain_change` | Narrate a past agent/user change from audit + history | `path\|batch_id\|rev -> plain-language diff summary + actor/device` | R | audit has no text; diffs scoped | S | 3 | no (gem #3, #6) |
| 26 | `undo_batch` | Reverse an applied batch as one new planned batch | `batch_id -> preview -> applied reversal` | W, undo mode native | write-scope | M | 3 | partial (inverse ops in journal) |
| 27 | `resolve_conflict_dialog` | Show both sides, apply keep_show/other/both/merge-patch | `path -> {shown, other, merge_preview}` then confirm | R then W confirm | both versions scoped | M | 3 | no (gem #4; resolve exists) |
| 28 | `list_chats` / `read_chat` / `append_chat_reply` | Planned `.frostflake/chats/` access without dot-folder breach | `chat_id? -> messages`; reply appends one message | R / W confirm | chats encrypted-sync; scope = chat client only | M | 3 | partial (chat storage planned) |
| 29 | `bulk_set_frontmatter` | One reviewed property edit across many notes (via batch) | `selector(folder/tag/base), key, value -> preview_batch plan` | W, confirm (batch) | write-scope all rows | M | 2 | no (batch + base exist) |
| 30 | `template_apply` | Create/append from a vault template with variables filled | `template_path, vars, target? -> created/appended note` | W, confirm | write-scope | S | 2 | partial (template vars in profile) |
| 31 | `canvas_add_card` / `drawing_layout` | Higher-level canvas/drawing ops (add card+edge, tidy layout) | `path, op -> new revision (model-level)` | W, confirm | write-scope | M | 1 | no (models exist) |
| 32 | `table_query` | Read a Markdown table as typed rows + explain a formula cell | `path, table_index -> rows; cell -> inputs/formula/result` | R | same | S | 2 | no (gem #9) |
| 33 | `word_stats` | Words/chars/reading time per note or folder | `path\|folder -> counts` | R | same | S | 1 | no |
| 34 | `device_activity` | Which device edited what, when (mesh-aware digest) | `since? -> [{device, paths, at}]` | R | device names only, scoped | M | 2 | partial (mesh state exists) |
| 35 | `detect_duplicates` | Near-duplicate candidates beyond `similar_pairs` threshold | `threshold? -> pairs with diff sketch` | R | same | S | 2 | no |

Explicitly not proposed as MCP tools: executing arbitrary Obsidian commands,
open-in-UI, plugin install/reload, and workspace save/load (Local REST API /
Obsidian CLI peers expose them: <https://github.com/coddingtonbear/obsidian-local-rest-api>,
<https://github.com/Storks/obsidian-mcp>). Frostflake has no running-app requirement
and the MCP server must work headless/offline; a future `open_note` hint for the
desktop app could be revisited, but it is not a gap for the agent interface.

### Ranked top 10

1. `backlinks` (+outgoing/unresolved) — graph reads every peer has; index already feeds Bases. S, no core.
2. `outline` — cheapest structure read; unlocks heading/block tools and agent navigation. S, no core.
3. `set_frontmatter` — promote the existing batch item to a tool; property workflows are daily work. S, no core.
4. `append_to_note` — the append/prepend ergonomics peers lead with, done byte-safely. S, no core.
5. `diff_versions` — turns history reads into answers; prerequisite for explain/undo. S, no core.
6. `changes_since` — "what changed / what did I write about X since..." digest; gem #6. M, partial core.
7. `suggest_links` (+ unlinked mentions) — the linking workflow agents are asked for most. M, partial.
8. `explain_change` + `undo_batch` — audit made legible and reversible; unique to Frostflake. S/M, partial.
9. `extract_section` (then `split_note`/`rename_heading`) — refractory PKM work as one reviewed batch. M, partial.
10. `weekly_review` + `complete_task` — task lifecycle closes the read-only task story. M, partial.

### Top 3 hidden gems

1. **Merge-with-the-user edits + `keep_both` conflict dialog** (gem #2/#4): agent writes
   that three-way-merge with concurrent typing, and conflicts resolved with both texts
   preserved — no plain-file MCP can promise either.
2. **Explain/undo your own writes** (gem #3/#12): audit log + batch journal + confirm/undo
   modes make the agent accountable and reversible by construction.
3. **One reviewed multi-file refactor** (gem #5): `preview_batch` byte ranges +
   exact-link-update moves turn rename/split/extract/tag-rename into a single
   confirmable change set.

## 5. Sequencing notes

Ship the S/no-core reads first (`backlinks`, `outline`, `diff_versions`,
`set_frontmatter`, `append_to_note`, `orphans_deadends`, `similar_notes`,
`table_query`): they need no format changes and immediately match peer surfaces.
Then the gem layer (`changes_since`, `explain_change`, `undo_batch`,
`resolve_conflict_dialog`, chat tools) once the write-mode setting lands, since
confirm/undo semantics are their safety story. Refactors (`extract_section`,
`rename_heading`, `move_block`) should wait for stable block ids from the syntax
tree so previews can name blocks, not just byte ranges. Literature/flashcard/
OCR items stay lowest: valuable, but they pull in extractors and new state and
should not block the core agent loop.
