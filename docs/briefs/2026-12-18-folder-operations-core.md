# Brief for Codex: folder operations in the core (move, rename, delete a folder)

/goal Add atomic folder move, rename and delete (to Trash) to the shared core with link updates, byte preservation and Undo, and expose them to web, desktop and MCP, on branch `codex/folder-ops-1218`.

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

## Goal

The Explorer redesign (`docs/design/conventional-ui.md`) needs folder operations that behave like a file manager: rename a folder, move a folder onto another folder (drag and drop), delete a folder to Trash with its notes, and Undo each of them. Today the host API is per file only (`moveNote(path, revision, newPath)`, `renameNote`, `deleteNote`), so the UI shows the folder entries disabled.

## Requirements

- One core operation per action over a folder tree: `plan` (preview with the list of notes moved, the links that will be rewritten, collisions) then `apply`, in the same plan/apply style as the existing move and link-update code (`crates/pkm-vault-fs/src/moves.rs`, `link_update.rs`, `crates/pkm-web/src/lib.rs` `plan_move_links`).
- All-or-nothing: either every note and attachment of the folder moves, or none does (journal or two-phase rename, no half-moved tree after a crash; verify with the existing crash/recovery test style).
- Links: wikilinks and Markdown links to moved notes are rewritten exactly as the single-note move does, bytes outside the rewritten ranges are preserved, external edits made during the operation are detected (revision checks) and abort without clobbering.
- Delete: moves the folder and everything in it into the existing Trash with enough information for restore to the original place; Undo restores it. Never deletes bytes.
- Names: collisions, case-only renames on case-insensitive filesystems, invalid names, moving a folder into itself or a descendant, hidden/system entries, read-only external vaults (refuse until the user confirmed editing), symlinks (refuse or skip, never follow out of the vault).
- Platforms: Rust core first; web host (OPFS and IndexedDB stores, Web Lock per vault), desktop (Tauri command), MCP tools (preview and apply, same scenario as the desktop per AGENTS.md). Mobile and web must be considered; no new on-disk format and no migration.
- UI hookup is NOT part of this brief (the Dev agent wires the Explorer afterwards); provide the host API methods `moveFolder`, `renameFolder`, `deleteFolder` (names open for your design) with TypeScript types in `packages/ui/src/host.ts`, optional like the existing ones so hosts without them keep the entries disabled.

## Files and area

`crates/pkm-vault-fs/**` (moves, link_update, trash), `crates/pkm-web/**`, `crates/pkm-mcp/**`, `apps/web/src/browser-host.ts` + storage, `apps/desktop/src-tauri/**` and `apps/desktop/src/tauri-host.ts`, `packages/ui/src/host.ts` (types only). Do not edit `packages/ui/src/explorer*.tsx` (another brief). Sub-agents are welcome for the web host, desktop and MCP surfaces after the core design is fixed.

## Tests (every bug fix and feature gets a test that fails without it)

- Core: plan/apply on a synthetic vault with nested folders, links in both directions, attachments, CRLF/BOM notes (byte preservation outside edited ranges), collision, descendant move, external edit during apply, power-cut/crash simulation mid-apply, Undo/restore round trip.
- Web: Playwright scenario on OPFS and IndexedDB; two tabs; Web Lock.
- Desktop: window scenario; MCP: preview/apply scenario.

## Verification

Heavy jobs only through `scripts/run_heavy.sh`; `check.yml` six green jobs on the exact final head containing current `origin/main`; report RED to GREEN test names, scenarios run and not run, CI run id. The orchestrator opens the machine PR, a Reviewer gives GO naming the SHA, then the orchestrator merges.

## Report

Branch plus full SHA, CI run id with six job results, design note of the operation (a short `docs/design/folder-operations.md`), scenarios run and not run, cleanup done, refused commands (listed, not retried).
