# Frostflake

A local-first notes app for Markdown vaults (Obsidian-compatible), with a Rust
core shared by desktop (Linux, Windows), web, Android, and an MCP server for
agents. Notes stay plain files; every edit is a byte patch that leaves the
rest of the file untouched. Sync works device to device or through a
self-hosted server that only ever sees encrypted data.

The plan, decisions, and dated history are in [plan.md](plan.md); the latest
result of every check is in [docs/verification.md](docs/verification.md);
working rules are in [AGENTS.md](AGENTS.md).

## Try it

Nightly builds are published as a [pre-release](https://github.com/ondreu/frostflake/releases/tag/nightly) when `main` is green and changed. [Install instructions and signing notes](docs/nightly.md).

## Status

Legend: **Operational** (built, checked, usable on synthetic vaults),
**Testing** (built, in verification or polish), **In progress (n%)**
(being built), **Designed** (decided, not built), **Not started**.
Nothing is used on a real vault yet; everything runs on synthetic vaults
until the prototype is complete.

Last updated: December 10, 2026.

### Core

| Part | Where | Status | Notes |
| --- | --- | --- | --- |
| Editing core (units, revisions, byte patches) | `crates/pkm-core` | Operational | Shared by every client, also as WASM |
| Vault files (durable writes, batches, recovery, moves) | `crates/pkm-vault-fs` | Operational | Moves update links; Linux recovery verified; concurrent desktop and MCP writes in recovery mode wait for the lock instead of failing (December 12); move link scan reads through the stamp-keyed parse cache, so a repeat preview on a 10,000-note vault is ~128 ms instead of ~454 ms (December 12) |
| External vault convention detection (read-only) | `crates/pkm-core/src/conventions.rs`, `crates/pkm-vault-fs`, `crates/pkm-mcp`, `packages/ui/src/host.ts` | Testing | One bounded walk detects daily notes, templates, task syntax, object candidates and bases in a vault the app did not create; `detect_conventions` is offered read-only by MCP, desktop/mobile Tauri, browser WASM and web server hosts; nothing is written |
| Syntax tree, phase A (lossless parser) | `crates/pkm-syntax`, `third_party/comrak` | Testing | Comrak 1.3.0 with a narrow patch; A2 done: fuzzed, benchmarked, background parsing; nightly fuzzing of 14 targets (parsers, write planners, sync and mesh wire) since December 12; not yet consumed |
| Syntax tree, phase B (editor, search, merge, preview on the tree) | several crates | In progress (98%) | Slice 5 done (December 11): undo/redo as inverse patch lists through one atomic `editNote` (grouped typing; refused over an outside change, never overwritten), IME composition saved only on `compositionend`, cross-unit selections as one per-unit patch list, end-to-end keystroke latency measured in the browser spike and the desktop window (see `docs/verification.md`) |
| Search and retrieval (BM25 + dense hybrid) | `crates/pkm-retrieval` | Operational | Desktop and MCP; RAG evaluation set kept separate; repeat search on a 10,000-note vault about 160 ms (cached candidates, December 12); repeat backlinks/tasks over the whole vault about 50 ms (shared parse cache, December 12) |
| Nested tags (shared matching, tag tree, subtree rename) | `crates/pkm-retrieval/src/tags.rs`, `crates/pkm-vault-fs`, `crates/pkm-mcp` | Testing | Core, MCP (`list_tags`, `rename_tag`, `tag_match`), desktop command, and WASM export; Obsidian tag characters including emoji, keycaps, and NFC-normalized marks ([design](docs/tags.md)); the tag panel waits for the UI pass |
| Bases (views over note properties) | `crates/pkm-retrieval/src/bases.rs` | Testing | Table, list, cards; formulas and functions; repeat Bases view on a 10,000-note vault about 56 ms (evaluator borrows cached rows, December 12) |
| Canvas | `crates/pkm-core/src/canvas.rs` | Testing | View and edit: cards, groups, connections, colors |
| Excalidraw drawings (Obsidian Excalidraw plugin files) | `crates/pkm-excalidraw`, `packages/ui` (`drawing-*.ts(x)`), desktop, web, MCP | Testing | `.excalidraw.md` and `.excalidraw` read and saved as one byte patch (unchanged files round-trip byte for byte); Excalidraw editor loaded on demand with autosave, conflicts, themes, read-only; SVG embeds; New drawing; MCP `read_drawing`, `create_drawing`, `edit_drawing` ([design](docs/excalidraw.md)) |
| Sheets (CSV grid) | `crates/pkm-core` | Testing | Cell edits as byte patches |
| HTML embeds (```` ```artefact ````) and full-screen views | `packages/ui` | Testing | Sandboxed frame, inline styles allowed, scripts blocked |
| Artifact runtime | `crates/pkm-core`, `packages/ui`, desktop, web, MCP | Testing | Click-to-run HTML and offline Preact+htm in a bounded JavaScript worker with per-artifact grants, shared state and sync, named vault bridges, MCP previews, and a chat card hook ([design](docs/design/artifacts.md)). |
| Web embeds (`<iframe>`, YouTube and X in notes, canvas link cards) and remote content setting | `packages/ui` (`web-embed*.ts(x)`), desktop and web hosts | Testing | Sandboxed cross-origin frame, Open in browser bar, remote images and embeds load by default with a setting (off by default in web server mode) ([design](docs/web-embeds.md)) |
| Markdown table grid editing | `crates/pkm-core/src/table.rs`, hosts in desktop/web/MCP | Testing | Structural edits (insert/delete/move row or column, stable numeric-aware sort, set cell) as byte patches via `plan_table_edit`/`planTableEdit`/`edit_table`; no grid UI yet |
| Table formulas (engine, recalculation as patches) | `crates/pkm-formula`, `crates/pkm-core/src/table_recalc.rs` | Testing | Desktop, WASM, and MCP bindings, reachable from the UI hosts as `recalculateTable`, identical results across hosts (parity tests, December 12); no formula UI yet ([design](docs/table-formulas.md)) |
| Visual Mermaid editor | `crates/pkm-mermaid`, `crates/pkm-vault-fs`, `crates/pkm-web`, `crates/pkm-mcp`, desktop commands, `apps/web/src/core.ts`, `packages/ui/src/mermaid-editor.tsx` | Ready | Lossless flowchart + sequence + state + class core: typed model per fence, edits as byte patches through the revision-checked write, MCP `read_mermaid`/`edit_mermaid`, WASM in a separate lazily loaded module (`pkm_mermaid.wasm`, 103 KB Brotli); ER/gantt/pie and other kinds round-trip unchanged as opaque. The block menu opens a Visual/Source flowchart editor (add, rename, relabel, reshape and delete nodes; add and delete edges; change direction) that writes only through the shared core; unsupported kinds open the source editor with a note ([design](docs/mermaid-editor.md)) |

### Apps

| Part | Where | Status | Notes |
| --- | --- | --- | --- |
| Shared UI and design system | `packages/ui` | V9 shell in verification | Chunk A adds Glacier workspace tabs, resizable panels, a vault switcher, a nested tag tree, Quick access and Deep search, nested phone Settings, and a disconnected AI workspace. See [UI coverage](docs/design/COVERAGE.md). User review December 8: far from the design draft, editor, canvas, and graph poor; refinement with the user from December 9; the December 9 prototypes are the target, specified in [docs/ui-spec.md](docs/ui-spec.md); slice 1 (draft colors, four-panel shell without a top bar, context note card, agent dock placeholder) slice 2 (context panel links, deeper accent) and slice 3 (Tasks view: list, board, matrix, behind optional host methods) and slice 6 (phone dock, note pill, three-state toolbar) and the Inbox view (Iris) merged December 9; Daily core merged; task core merged (the Tasks view lists real tasks); object types core and bindings merged (MCP, desktop, web); slices 4 and 5 merged December 10 (`112f76c`): the Daily view (editor and optional outliner, Settings → Daily notes), Objects (Settings → Objects writing `types.json`, New object, Files / Tags / Objects explorer switch with Tags a placeholder) and the full phone dock (Home, Inbox, Tasks, Daily, Agent); the Tiptap rich editor merged December 10 (`1c2e981`) with Iris's review fixes; Markdown typed in it becomes structure (`### `, `- `, `1. `, `> `, `- [ ] `, ```` ``` ````). The slash (`/`) menu's first slice merged December 10 (`dcf3131`); a property value of the wrong declared kind is refused with a plain message ("Age must be a number.") in MCP, desktop and web object creation and batch frontmatter writes. Welcome, editor, preview, settings, explorer, graph; phone shell below 820 px (list, note, search/sync panels, Markdown toolbar); phone search uses the shared pkm-retrieval BM25 in WASM |
| Welcome, vault setup and creation | `packages/ui`, desktop and browser hosts | V9 in verification | Quiet Crystal, recent vault controls, starter content choice, sync join, read-only confirmation, and the compact type picker. See [UI coverage](docs/design/COVERAGE.md). |
| Note editor | `packages/ui` | V9 in verification | Compact formatting and View options, block source editing, core block operations, per-vault line width, and property placement. See [UI coverage](docs/design/COVERAGE.md). |
| Markdown grids and sheets | `packages/ui`, desktop and browser hosts | V9 in verification | Full-screen editable Markdown grid, formula bar and recalculation, row and column tools, and CSV and Markdown export. CSV sheets have a cell bar and CSV export. |
| Bases UI | `packages/ui` | V9 in verification | Wide table, list and card views with editable note properties, and unboxed direct Base embeds that share the vault permissions. A visual definition editor is Planned. |
| Graph and Canvas UI | `packages/ui` | V9 in verification | Full-panel graph with vault and local scope, ghost filter, pan and zoom, similarity edges, and keyboard relationship navigation. Canvas keeps its existing editing tools. |
| Tasks UI | `packages/ui` | V9 in verification | List, Board and Matrix, with List on phones. Tasks use the vault filter and support creation, metadata edits, and live query blocks through the shared core. Device settings control the default view, completed rows in List, and Matrix urgency. |
| Comments UI | `packages/ui` | V9 in verification | Range annotations, a Context list, and revision-checked add, edit and delete. The note keeps Obsidian comment syntax. |
| Markdown rendering | `packages/ui` | V9 in verification | Foldable callouts with in-place block source, unboxed Mermaid, square quotes, subtle inline code and thin table rules. The flowchart visual editor opens from the diagram's options menu. |
| Desktop, Linux | `apps/desktop` (Tauri) | Testing | Window tests in `scripts/desktop_checks.sh` |
| Desktop, Windows | `apps/desktop` | In progress (45%) | Windows durable writes, busy retries, portable path rules, and the recovery store (hard-link port, NTFS only) built; pruning shares the Linux rules and retries records held by another process; workspace and desktop tests pass under Wine and core/vault/MCP tests in a `windows-latest` CI job; not yet run by hand on a Windows machine ([checklist](docs/windows.md)) |
| Web | `apps/web` | Testing | OPFS and IndexedDB stores, both syncing; native pkm-retrieval search through the WASM ABI; `frame-ancestors 'none'`; Chromium, Firefox, WebKit runs |
| Web server mode (no-trace sessions from the sync server) | `apps/web` (`?mode=server`), `crates/pkm-sync-server`, pairing crates | In progress (80%) | Engine merged on `main` (December 9): memory-only store and storage guard, 8-hour session devices with approval wraps, `rotation_due`, paged heads, background full-text index, typed host states. Part 2 merged (December 9): extension by a fresh approval, rotation from a durable browser device (shared `pkm-sync-keys` crate). No visual UI yet; first pull linear (5,000 notes ready in 15.2 s, was 267 s); attachments load on open, with a memory-budget refusal before download and rename/delete without download (December 9); Firefox and WebKit pass (December 9; WebKit OPFS unverified) ([design](docs/web-server-mode.md)) |
| Attachments (open by type) | `crates/pkm-core` (`file_kind`), `pkm-vault-fs`, `pkm-image`, `packages/ui` (`attachments.tsx`), desktop and web hosts | Testing | Images in the app (embeds and explorer; TIFF and other webview gaps converted natively), CSV/TSV in the grid, text read-only, other files in the default app or as a download; remote images and web embeds load by default (setting). Android default-app opening verified on the emulator (content URI with a read grant, symlink escape refused); `[[file.docx]]` and `![[photo.png]]` resolve to any vault file (December 9); paste or drop of any file into a note or onto an explorer folder imports it into the vault's attachment folder (merged December 11, `028dfb3`) ([design](docs/attachments.md)) |
| Android | `apps/desktop` (Tauri mobile) | In progress (35%) | Welcome screen and app-storage vaults in an APK; phone shell with full-text search; emulator smoke runs on the Bazzite desktop (Iris; default-app opening verified December 9); server credentials stored with an Android Keystore AES-GCM key (pairing, no plaintext, and restart verified on the emulator December 9; one vault entry per folder whichever path reaches it, verified on the emulator December 9); recovery kit save writes the same bytes to the document picked in the save dialog on Android (emulator check pending); December 12 smoke: first-run vault creation fixed (Android SELinux refused hard links; new files now commit through named staging plus a no-replace rename) |
| MCP server for agents | `crates/pkm-mcp` | Operational | Read, search, batch writes with preview, audit; read-only `detect_conventions` for external vaults (daily notes, templates, task syntax, object candidates, bases; December 10); `capture` writes inbox notes; tasks with a per-vault filter (`task_filter`, `add_task`; December 10); comments (`list_comments`, `add_comment`, `edit_comment`, `remove_comment`), similar-note pairs (`similar_pairs`) and backlink context in `read_note` (December 11); daily notes; object types (`list_object_types`, `create_object`); Excalidraw drawings (`read_drawing`, `create_drawing`, `edit_drawing`); hidden folders (`.obsidian`, `.git`, `.frostflake`, other dot-folders) refused for note tools and note reads size-capped (security hunt, December 12); digest/maintenance tools `changes_since`, `suggest_links`, `explain_change`+`undo_batch`, `extract_section`, `weekly_review`+`complete_task` in the shared core (December 12) |

### Sync

| Part | Where | Status | Notes |
| --- | --- | --- | --- |
| Sync server and client engine | `crates/pkm-sync*` | Testing | Encrypted; attachments, rewinds, power-cut runs; key epochs and wrapped keys; X25519 wrapping registration, client keyrings, rotation job and desktop trigger; recovery-kit wraps for every epoch, web multi-epoch read and write old-blob GC after a finished rotation (every version is kept), and a publish rate limit; one shared exclude rule (server, mesh, web): hidden folders such as `.obsidian`, `.trash` and `.frostflake` sync, the Obsidian workspace layout and OS junk stay local, per-vault `.frostflake/sync.json` with Settings → Sync toggles and extra patterns in every app (merged December 10, `b44644f`); conflicting edits pend as records to review and resolve on every host and MCP, no conflict copy files (sync step 2, December 12); renames race cleanly on both paths — rename-vs-edit lands at the new name with the edit, rename-vs-rename settles on the smaller device id with the other name in history, binary keep-both writes a numbered sibling at resolve time (sync step 3, December 12); per-note version history over the server's retained versions and the mesh logs — list/read/restore as a new version, empty history state on an unsynced vault, with compare and restore in the note’s View options (T17, December 12); December 12: signed membership chain (devices sign Create/Add/Remove; epoch publication signed by a member; the server can no longer inject a wrapping key, epoch or replay; crypto issue 1 closed); signed history checkpoints refuse server rollback and trimming end to end on native, web and server-mode clients (CMR-03; a user-confirmed path after a legitimate server restore is in progress) and secret keys are wiped on drop (CMR-05); a server stress hunt fixed six bugs (SSS-02/04/08–11, December 13) |
| Server pairing (setup code, join link, devices) | `crates/pkm-pairing`, `pkm-sync-server`, `pkm-sync-setup`, desktop | In progress (95%) | Native, desktop, and web setup worker/host done; the shared web recovery kit is bound; the browser setup check passes end to end; the existing-kit entry comes with the UI pass; Android and bridge later |
| Device-to-device sync (mesh) | `crates/pkm-mesh*` | Testing | Signed membership, recovery kit, desktop setup; converges under churn with chunked history (B1, December 12); conflicts pend for review instead of copy files (sync step 2); removals cannot cascade through the device doing them, and a removed device knows it (B3, December 12); 64 KiB pre-authentication message cap (crypto issue 4); history compaction keeps logs bounded (B2: 36–57 MB after the churn run instead of 742 MB, all devices byte-identical, December 12); a stress hunt fixed below-floor content resolution and criss-cross merge bases (merge algorithm 11, December 13); compaction keeps future merge bases, so a kill -9 probe no longer splits devices (MESH-STRESS-06, merge algorithm 12, December 13) |
| Automatic conflict merging | `crates/pkm-core/src/merge.rs` | In progress (40%) | Structured three-way merge (lines, words, blocks, table cells, list reorder) and conflict-prompt data merged December 11; per-note pending-conflict records and resolve calls merged December 12 (sync step 2); version history read/restore merged December 12 (T17); rename vs edit, rename vs rename and binary conflicts handled without copy files December 12 (sync step 3, [design](docs/sync-auto-merge.md)) |
| Self-hosting guide | `docs/self-hosting.md` | Tested | Commands, image transfer, Compose with Caddy, browser/native pairing, exact-byte sync, rotation, removal, and `/v1/about` checked on a NAS on December 9, 2026; native CLI join CA support remains a documented code gap |

## Security and cryptography

Sync is end-to-end encrypted: notes are encrypted on your devices before they reach a sync server or another device, so a server operator stores ciphertext; it still sees metadata such as file counts, sizes, timing, and device ids. Notes on your own devices are not encrypted at rest beyond file permissions and the OS keyring for secrets. Frostflake uses established, widely reviewed libraries for the primitives (ChaCha20-Poly1305 for encryption, X25519 for key agreement, SPAKE2 for pairing codes, Ed25519 for device signatures, the Noise protocol for direct device-to-device connections, HMAC-SHA-256 for key derivation, BIP39 recovery words, and TLS through rustls). The way Frostflake combines them (pairing, recovery, key epochs, mesh membership) is its own design and **has not had an external audit**. [docs/crypto.md](docs/crypto.md) lists every key, protocol, and assumption, with the threat model and known open issues (several are still unfixed).

**Break it.** If you can read a note you should not be able to read, impersonate a device, keep access after being removed from a vault, or recover a key, we want to know. Please report it privately rather than in a public issue: through GitHub's private vulnerability reporting for this repository, or by email to SECURITY-CONTACT-TODO. See [SECURITY.md](SECURITY.md).

## Checks

`scripts/check.sh` runs formatting, Clippy, all tests, WASM and lock-file
checks, and the integration harnesses; CI runs it on every push to `main`.
Desktop window tests: `scripts/desktop_checks.sh`. Web browser tests:
`scripts/web_checks.sh`. Supply-chain, known-answer, property and fuzz checks for the
crypto code are listed in [docs/crypto.md](docs/crypto.md#automated-checks):
cargo-deny runs in CI on both lockfiles, and the parsers that take
untrusted bytes have fuzz targets that run nightly in CI.

## Licence

Frostflake is free software under the GNU Affero General Public License,
version 3 or any later version (`AGPL-3.0-or-later`); see `LICENSE`. If you
run a modified version as a network service (the sync server or the web
app), you must offer its users the corresponding source. Code under
`third_party/` keeps its own licence (comrak: BSD-2-Clause, see
`third_party/comrak/COPYING`).
