# Brief for Codex: shell fixes, history view and media (user UI check, December 20, wave 1)

/goal Fix the user's shell findings: compact layout by default, no pinned bases, Hearth and Quick access exclusive by setting, back/forward between notes, rename by editing the title, a short Welcome, dropdowns in the UI colours, task checkbox and board fixes, a two-pane version history, and PDF and audio opened in the app. Branch `codex/shell-fixes-1220` from current `main`.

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

You run in a cloud sandbox: ignore `scripts/run_heavy.sh` and the Hardware section, run tools directly; the absolute limits still apply.

## Read first

`AGENTS.md` (including "Speed mode"), `docs/design/conventional-ui.md` (no instructional paragraphs, plain words), `packages/ui/src/shell.tsx`, `workspace-tabs.tsx`, `switcher.tsx`, `settings.tsx` (only the settings named below), `welcome.tsx`, `welcome-copy.ts`, `note-history.tsx`, `tasks-model.ts`, `tasks-view.tsx`, `attachments.tsx`, `preview-parts.tsx`, `editor.tsx` (title/rename and open routing only), `tokens.css`, `ui.css`, `workspace.css`.

## Requirements (each is a user finding)

1. **Compact layout is the default** for new installs and new notebooks (existing explicit user choices are kept).
2. **No pinned bases** in the shell (remove the pinned-bases strip and its setting; bases stay reachable through Objects/Databases and links).
3. **Hearth and Quick access are exclusive**, chosen by one setting: either Hearth is the home everywhere (new tab opens Hearth, the left Hearth button stays) or Quick access is (new tab opens Quick access, no Hearth button). Never both.
4. **Back and forward** between notes: arrows in the note header (and Alt+Left/Alt+Right, mouse back/forward buttons, the phone's Back) walk the per-tab navigation history, including links followed and objects opened from the Objects panel.
5. **Rename by editing the title** for every file kind that shows a title (notes, Excalidraw drawings, canvases, tables, bases, File wrappers): click the title, type, Enter or blur renames through the existing revision-checked rename/move with link updates; Escape cancels; a collision shows a plain sentence.
6. **Welcome text**: keep the two choices with one short line each; remove every other explanatory sentence (the user says nobody will read it). No hints under the buttons.
7. **Dropdowns** (`select`, menus, popovers) use the UI surface colours of the current theme inside, not the browser default.
8. **Tasks**: checkboxes of tasks in progress render (today they do not); on the board view the task card has no status switcher (the column is the status; moving a card changes it).
9. **Version history**: a two-pane view — versions in a column on the left (time, device, size change), a preview on the right of the selected version (rendered read-only like the editor; a plain diff toggle is welcome), Restore on the selected version through the existing revision-checked restore.
10. **PDF and audio open in the app**: PDF in a viewer pane (the browser's built-in PDF rendering through an object URL is fine on web and desktop; Android WebView needs a JS renderer such as pdf.js loaded lazily — check `WEB_BROTLI_CAP`); audio (mp3, m4a, ogg, wav, flac where the platform supports it) with a plain player. Both through `attachments.tsx`/`preview-parts.tsx`, also inside a File wrapper.

## Files and area

The files listed in Read first, `apps/web/src/vault-app.tsx` and `apps/desktop/src/**` only for wiring, `packages/ui/tests/**`, `scripts/web_*.mjs` probes. Not: `rich-editor.tsx`, `block-controls.tsx`, `slash-menu*`, `format-bar.tsx`, `comments.tsx`, `properties.tsx`, `artefact-view.tsx`, `artifact-view.tsx`, `web-embed.tsx` (a Claude session works on the editor at the same time on `claude/editor-polish-1220`); `object-shell*`, `object-dialogs.tsx`, `canvas*`, `sheet*`, `grid*`, `mermaid*`; `crates/**` unless a host method is missing (then report).

## Tests

Every behaviour with a unit test that fails without it (default layout, exclusive home setting, history stack, rename via title, task checkbox rendering, board card without switcher, version list model). A browser probe `scripts/web_shell_fixes_probe.mjs` wired into `scripts/web_checks.sh`: each requirement on OPFS × 1440x900 and 412x915 × light and dark, with a synthetic PDF and a short synthetic audio file. Keep every existing probe green; list each assertion you change.

## Verification

In your sandbox: `node --experimental-strip-types --test packages/ui/tests/*.test.ts apps/web/tests/*.test.ts`, `npx tsc -p apps/web/tsconfig.json` if dependencies are installed, the probe if Playwright is available. Push to `codex/shell-fixes-1220` after each step; the Orchestrator opens the PR and CI runs there. `WEB_BROTLI_CAP` (570,000) is never raised: lazy chunks for the PDF viewer.

## Report

Branch plus full SHA; per requirement 1–10 done / partial / not done with `file:line`; RED → GREEN test names; strings added or removed; refused commands (listed, not retried).
