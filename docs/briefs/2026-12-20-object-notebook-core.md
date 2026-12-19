# Brief for Codex: object notebook core (slice 1 of docs/design/object-notebook.md)

/goal Give the shared core what object notebooks need: the notebook kind marker, placement of every file kind, type-wide schema changes and type changes as journaled all-or-nothing operations with Undo, and File wrappers; exposed to web, desktop and MCP; on branch `codex/object-core-1220`.

Absolute limits (verbatim from AGENTS.md):

- Never delete the user's data. Never damage the machines.
- Never suspend, reboot or power off the user's machines; no Wake-on-LAN; never cut the network or Wi-Fi; no firewall, router, DNS or VPN changes. If a machine does not answer: stop, push, report.
- Never touch real disks; loop files only. Synthetic vaults only in tests.
- Tokens, keys, setup codes, recovery words and passphrases never appear in status, errors, logs, screenshots, UI or argv.
- No sudo without the user's approval. No paid model calls without the user's approval.
- If a command is refused by an approval gate or a deletion is blocked: do not retry or work around it; list it in the report.
- Stop or delete only processes and files your own task created.
- Heavy jobs only through `scripts/run_heavy.sh` with the shared slots (see Hardware). Never a private lock directory or another way around the slots.
- On the NAS and the build desktop, never touch the services, folders and ports the local operations file lists as the user's or Hermes's.

You run in a cloud sandbox: ignore `scripts/run_heavy.sh` and the Hardware section, run cargo directly; the absolute limits still apply.

## Read first

`docs/design/object-notebook.md` (the design; this brief is its slice 1), `docs/objects.md` (a type's definition is its template note), `crates/pkm-objects/src/lib.rs`, `crates/pkm-vault-fs/src/objects.rs` (`object_types`, `update_type`, `rename_type`, `notes_with_type`), `crates/pkm-vault-fs/src/folders.rs` (the journaled plan → apply → undo pattern to follow), `crates/pkm-vault-fs/src/batch.rs`, `crates/pkm-core/src/file_kind.rs`.

## Requirements

1. **Notebook kind.** `.frostflake/notebook.json` with `{"version": 1, "kind": "objects"}`; absent means a folder notebook. Read it in the vault layer; write it when an object notebook is created (the seed plan for a new notebook adds it). No other new files or formats.
2. **Placement.** One core function decides where a new file of each kind goes in an object notebook: typed notes in their type's folder (the type's plural), Tables in `Tables/`, Drawings in `Drawings/`, Canvases in `Canvases/`, Views in `Views/` (type bases are generated there by `plan_type_base`), other files' bytes in `Attachments/` with a File wrapper (requirement 5). Folder notebooks keep today's behaviour exactly.
3. **Type-wide schema change** (new operation; do not change `update_type`'s current semantics for folder notebooks):
   - Actions: add a property (key, kind, optional preset value), remove a property, rename a property; for one type.
   - **Plan** lists the template and every object of the type (by `type:` in frontmatter, wherever the file is), each with its expected revision and the exact frontmatter byte splice; nothing outside the frontmatter changes; CRLF, BOM, key order and comments preserved; a missing frontmatter block is created only for add. Remove/rename report the values that will leave the note (so the UI can say "kept only in version history").
   - **Apply** is journaled before the first write (as `folders.rs`), all-or-nothing: any file whose revision differs from the plan aborts with **nothing** changed (unlike `rename_type`, which skips and reports). Crash recovery finishes or rolls back from the journal.
   - **Undo** by receipt id restores the exact previous bytes; refuses if any file changed since.
   - Vault-wide property kinds (`.obsidian/types.json` per `docs/objects.md`) stay consistent with an add/rename.
4. **Type change of one object.** Plan/apply/undo: new type, a mapping `{old_key → new_key | drop}` or "start from the new template"; rewrites the frontmatter (`type:` included) and moves the note into the new type's folder with the existing link-updating move, in one journaled operation with one Undo.
5. **File wrappers.** For a non-note, non-table/drawing/canvas/base file in an object notebook: a wrapper note of the built-in type `File` in `Files/` with `file: "[[Attachments/<name>]]"` and an empty body; creating a File object writes the bytes and the wrapper in one operation. Reading: given an attachment path, find its wrapper (by the `file:` link). Built-in type `File` is part of the default types; so is `Inbox item` (folder `Inbox`, properties `processed: false`, `processed_to:`), replacing today's Inbox capture shape for object notebooks only.
6. **Surfaces.** Rust core first; then the same operations on the web host (OPFS and IndexedDB stores, under the vault's Web Lock like folder operations), the desktop Tauri commands, and MCP tools (`preview_schema_change` / `apply_schema_change` / `undo_schema_change`, `preview_type_change` / `apply_type_change` / `undo_type_change`, apply only with `--allow-write`), and TypeScript types plus optional `NoteHost` methods in `packages/ui/src/host.ts` (optional, like the folder methods, so hosts without them hide the UI). **No UI** beyond the types: Dev agents build the screens.
7. **Removed:** the vault presets and profile sliders in `crates/pkm-profile` and their WASM/host exports (`presets`, `pkm_profile_presets`), with every caller updated so the build stays green. Allowed in `apps/web/src/main.tsx`, `apps/web/src/vault-app.tsx`, `packages/ui/src/welcome.tsx` and the matching desktop/Settings callers (clarified December 20): only the minimal, mechanical changes this removal needs — drop the preset calls and profile plumbing; in the Welcome no preset select, no sliders, no "Loading vault profiles…", the Create button does not wait for presets, and Create makes an object notebook (writes `.frostflake/notebook.json` through the seed plan) with the existing name, location and starter-notes fields unchanged. No redesign of the Welcome, no "Open a folder → folder notebook" flow, no Explorer or Objects UI: a Dev agent builds those on top of this branch. Probes asserting the preset UI get only their assertions updated, each listed in the report.

## Files and area

`crates/pkm-objects/**`, `crates/pkm-vault-fs/**`, `crates/pkm-profile/**`, `crates/pkm-web/**`, `crates/pkm-template*/**` only where presets are exported, `crates/pkm-mcp/**`, `apps/web/src/browser-host.ts`, `apps/web/src/storage.ts` (only to add the journal hooks, as for folders), `apps/web/src/core.ts`, `apps/desktop/src-tauri/**`, `apps/desktop/src/tauri-host.ts`, `packages/ui/src/host.ts` (types and optional methods only), docs (`docs/objects.md`, `docs/design/object-notebook.md` status line). Not: `packages/ui/src/**` other than `host.ts` and the minimal `welcome.tsx` change of requirement 7.

## Tests (every new behaviour has a test that fails without it)

- Core: add/remove/rename property over a type with 3 objects plus the template, including CRLF, BOM, a note with no frontmatter (add only), a note whose `type:` matches but lives outside the folder, a hand-edited template; byte preservation outside the splices (compare bytes); an external edit between plan and apply aborts with nothing changed; a simulated crash after each journal step recovers to all-old or all-new; Undo round trip byte-exact; Undo refused after a later edit; 2,000 objects in one type under 2 s on the CI runner.
- Type change: mapping, drop, start-from-template; link updates in both directions; Undo.
- File wrapper: create, find wrapper from attachment, links resolve.
- Folder notebooks: an existing test vault without `notebook.json` behaves exactly as before (no placement change, no wrapper).
- Web: one probe on OPFS and IndexedDB for a schema add and Undo; desktop and MCP: one scenario each for preview/apply/undo.

## Verification

In your sandbox, before each push: `cargo fmt --all -- --check`; `cargo clippy --locked --workspace --all-targets -- -D warnings`; `cargo test --locked -p pkm-objects -p pkm-vault-fs -p pkm-profile -p pkm-web -p pkm-mcp` (and every crate that depends on a crate you changed); `cargo check --locked --target wasm32-unknown-unknown -p pkm-web` if the target is installed. If Node is available: `node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts`. Push to `codex/object-core-1220` after each meaningful step; the Orchestrator opens the PR, the six `check.yml` jobs run there, and a Reviewer GO naming the SHA is required (data-safety path) before the merge.

## Report

Branch plus full SHA; the design of the schema-change operation in ten sentences (journal format, abort rule, undo rule) with `file:line`; the list of public functions, host methods and MCP tools added or removed; RED → GREEN test names; the 2,000-object timing; scenarios run and not run; refused commands (listed, not retried).
