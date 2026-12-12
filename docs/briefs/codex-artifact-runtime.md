# Codex task: artifact runtime

Read first: `AGENTS.md`, `docs/design/WORKFLOW.md`, `docs/design/artifacts.md` (the design; decisions of December 12 are binding), `docs/sync-auto-merge.md`, and `plan.md` (Status, December 12 entries on artifacts and Hearth).

## Goal

Agent-built and user-built artifacts run safely inside Frostflake on desktop, web and Android, through the shared Rust core. This is the base Hearth cards stand on, so finish it first; Hearth can start in parallel on its layout and shell.

## Scope

1. **Formats.** Inline ```` ```artifact <type> ```` fences in notes, and artifact files (`.html`). Reconcile the legacy ```` ```artefact ```` static embed (`packages/ui/src/artefact-view.tsx`, `fence-info.ts`) into the single syntax the design gives. Plain ```` ```mermaid ```` stays unchanged. Obsidian must still show a readable code block.
2. **Sandboxed runner.** A sandboxed frame that runs artifact scripts with the frame CSP from the design:
   - no same-origin access, no host IPC, no network by default;
   - the 2 MB size cap and a CPU watchdog of about 5 s;
   - click-to-run on first use.

   Profiles are plain HTML+JS and a vendored, pinned, integrity-checked Preact+htm (no build step, works offline). A profile never grants privileges.
3. **Permissions.** Android-style, per artifact: named capabilities (network with its hosts, vault query, vault actions) are granted once, remembered, listed in Settings, and revocable. An optional setting (off by default) asks again when the artifact's content changes; the trust hash excludes the state section.
4. **State inside the artifact.**
   - The data section and the `frostflake.state.get/append/replace` API work as the design describes.
   - The host writes the section as a byte patch through the shared core, never from the frame. Records are line-per-record and size-capped.
   - Add a record-union merge rule in `pkm_core::merge` so concurrent appends from two devices merge.
   - A conflicting `replace` goes through the existing pending-conflict flow.
5. **Bridges.**
   - **Read-only query bridge:** tasks query, search, recent notes, and frontmatter/Base queries.
   - **Narrow action bridge:** append to the daily note, toggle a task, create a note from a template.
   - Both go through the shared core under their named permissions. There is no raw file access.
6. **MCP and AI.**
   - MCP tools to create, read, update and embed artifacts. Inline below the 8 KB threshold, a file above it.
   - They follow the AI write modes (read-only, confirm before apply as the default, undo over confirm).
   - A short agent skill text tells agents how to build artifacts.
7. **Chat card hook.** A component that shows an artifact as a card with Save (as a standalone artifact) and Insert into note. The AI chat itself is not in scope.

Desktop and MCP must cover the same scenario. Consider web and Android, where the frame and CSP differ by host. The design doc has a section per host.

## Non-negotiables

- Data safety:
  - byte preservation outside the edited range;
  - a refusal on an external change between read and write;
  - no write into an external vault before the user confirms editing.
- Security tests:
  - frame escape attempts: parent access, `ipc.localhost` and `asset.localhost`, navigation, popups, storage;
  - a network attempt without permission;
  - a permission granted to one artifact is not usable by another;
  - a state write cannot reach outside its section.
- Every bug fix gets a test that fails without the fix.
- Stable i18n keys with English defaults. English everywhere.

## Delivery

- Work in small chunks on `claude/artifacts-runtime-*` branches. Each one includes current `main`.
- Gate: all six GitHub CI jobs green on the exact commit (check, web, desktop, docker, windows, supply-chain).
- Record results in `docs/verification.md` and a dated Status entry in `plan.md`. Update the README status table.
- For each chunk, report the full SHA, the commands run with their exit codes, and what remains unverified (for example physical phone checks).
