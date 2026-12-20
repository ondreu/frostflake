# Brief: editor and block polish (user UI check, December 20, wave 1)

/goal Make the note editor feel finished: a clean block handle that owns "Edit source", correct inline formatting, Tab indenting, writable quotes, a real source mode, clean artifact embeds, floating comments, Obsidian-like properties and smooth motion. Web first; the same shared UI on desktop and Android. Branch `claude/editor-polish-1220` from current `main`.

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

Speed mode is on (AGENTS.md "Speed mode"). Editor changes that alter the bytes written for a user action (formatting, indent, quote typing, source edits) must keep the byte-preservation guarantees in `docs/` (round-trip of untouched Markdown is byte-exact); if you change how a write is produced, say so in the report and the Orchestrator asks the Reviewer.

## Read first

`AGENTS.md`, `docs/design/conventional-ui.md` (design rules: no instructional paragraphs in the UI, plain words, hidden settings), `packages/ui/src/rich-editor.tsx`, `block-controls.tsx`, `slash-menu.ts`, `slash-menu-view.tsx`, `format-bar.tsx`, `editor.tsx`, `comments.tsx`, `properties.tsx`, `artefact-view.tsx` / `artifact-view.tsx` / `web-embed.tsx`, `outliner-view.tsx` (existing indent logic), `ui.css`, `workspace.css`, `tokens.css`.

## The user's findings (each is a requirement)

1. **Block handle.** Today it looks like three dots at the start of the line and overlaps the text. Make it a quiet grip in the left gutter (visible on hover or focus, never over the text, keyboard-reachable), opening a compact menu. Its menu is short and ordered by use (turn into, duplicate, move, copy link, delete, and the block's own settings). Optimise what the menu shows per block kind.
2. **"Edit source" lives only in the handle menu**, and only for blocks that need it (code, math, Mermaid, tables, embeds, HTML/artifact, callouts with options, frontmatter-like blocks). Not for dividers, quotes, paragraphs, headings, lists. Remove the separate source button from the UI.
3. **Source mode** looks like the normal editor (same font, width, padding, theme, caret), just showing Markdown source with syntax colouring; no boxed textarea look.
4. **Tab / Shift+Tab** indent and outdent list items, tasks and nested blocks (as the outliner does); in code blocks Tab inserts indentation; it never moves focus out of the editor while typing.
5. **Inline code:** bold (or any mark) applied to a selection inside inline code must not produce broken output; either apply to the whole code span or be disabled there (choose the Obsidian behaviour). Removing inline code formatting must work from the format bar, the shortcut and the slash/handle menu.
6. **Quotes:** typing in a quote works in the rich editor (today only in source mode).
7. **Slash menu** offers **Base** (embed an existing `.base` or create a new one) in the same way as other embeds.
8. **Artifact and HTML embeds** render as a clean window into the artifact: no "HTML embed" label, no `Height=###`, no visible settings; all settings (height, source, permissions) live in the block handle menu.
9. **Comments** float next to the text in the middle panel, aligned with their anchor (as in Google Docs), not in the right panel; on a phone they open from a marker in the margin.
10. **Properties** are collapsed by default (one quiet line: "Properties · N"), and expanded they look like Obsidian's: a two-column key/value list, type icon per key, inline editing, add property at the end; in an object notebook keys come from the type (no adding keys there: that is Settings → Objects).
11. **Smoothness:** scrolling, caret movement and animations are smooth (no jank): find what makes scroll jerky (layout thrash on scroll, synchronous measuring, large re-renders) and fix it; respect `prefers-reduced-motion`.

## Files and area

`packages/ui/src/**` editor-related files listed above and new components, `ui.css`/`workspace.css`/`tokens.css`, probes `scripts/web_*.mjs`, `packages/ui/tests/**`. Not: `object-shell*`, `object-dialogs.tsx`, `explorer*`, `welcome*`, `settings.tsx`, `note-history.tsx`, `tasks-*`, `attachments.tsx`, `preview-parts.tsx` media rendering, `canvas*`, `sheet*`, `grid*`, `mermaid*` (Codex and later waves work there); `crates/**` (report if the core needs a change).

## Tests

Unit tests for every behaviour that has a model (handle menu entries per block kind, indent/outdent transforms, inline-code mark rules, quote typing, slash Base entry); a browser probe `scripts/web_editor_polish_probe.mjs` wired into `scripts/web_checks.sh`: each finding above exercised on OPFS × 1440x900 and 412x915 × light and dark, with byte checks that untouched Markdown is unchanged after editing elsewhere, and a scroll smoothness measurement (long note, frame times during programmatic scroll; report p95). Screenshots of every state; look at them. Every bug fix has a test that fails without it. Keep every existing probe green; list each assertion you change.

## Verification

On the build desktop: everything through `scripts/run_heavy.sh` (`node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts`, `tsc -p apps/web/tsconfig.json`, the probes you touch). In a cloud sandbox: the Node tests and `tsc` directly, probes if Playwright is available, CI for the rest. `WEB_BROTLI_CAP` (570,000) is never raised: new UI goes into lazy chunks. Push after each meaningful step; the Orchestrator opens the PR; six `check.yml` jobs green on the final head.

## Report

Branch plus full SHA; per finding 1–11: done / partial / not done with `file:line`; RED → GREEN test names; scroll p95 before/after; screenshots looked at; any write-path change (for the Reviewer); refused commands (listed, not retried).
