# AI chat: first slice (December 21, 2026)

User request: the AI workspace should be "the ultimate way to chat with your
PKM, or build and edit it with the help of AI". Decisions: any model
endpoint first; the key in this browser only; no dock until a model is set
up. Design: [docs/design/ai-workspace.md](../design/ai-workspace.md).

## What changed

- Settings → AI (provider, address, write-only key, model with the
  provider's list, AI changes mode, send the open note).
- The AI workspace chats: conversations kept on the device, streamed
  answers in Markdown with working wikilinks, activity rows for what the AI
  read, change cards with before/after, Apply / Discard / Undo, Stop.
- The dock returns once a model is set up, showing the same conversation.
- Tools run through the existing `NoteHost` calls; writes are proposed
  changes applied through revision-checked writes.

## Tests

- Unit: `packages/ui/tests/ai-chat.test.ts`, 16 tests: config keeps the
  key apart; readiness; key redaction; SSE parsing across split chunks;
  OpenAI-compatible and Anthropic streams with tool calls split over
  deltas; a refused key gives a sentence without the key; the agent loop;
  exact-match replace in bytes; path resolution; read-only refuses writes;
  Discard writes nothing; Apply changes only the passage and Undo restores
  every byte (UTF-8 frontmatter); a note changed after the proposal is not
  overwritten; append and create with Undo.
- Browser: `scripts/web_ai_chat_probe.mjs` (wired into
  `scripts/web_checks.sh`) against a fake OpenAI-compatible provider served
  by `page.route`; no real model is called. 8 checks: setup in Settings
  (key saved, never shown again, not stored with the config, sent only as a
  header; model list); the dock appears; read → card → nothing written
  before Apply → exactly the proposed bytes after Apply → Undo restores every
  byte; Discard writes nothing and the model is told; conversations persist
  across a reload; the key never appears in the page; a 401 that echoes the
  key reads as "The provider refused the key." with the key replaced;
  phone chat in read-only mode offers no write tools and sends no
  Authorization header.
- RED before: on `claude/ai-placeholders-1797875890` (09bc69b) the probe
  fails 7 of 8 checks (no Set up AI, no Settings → AI; only "the key never
  reaches the page" passes, trivially). GREEN after:
  8/8 in Chromium, light and dark.
- `scripts/web_ai_surfaces_probe.mjs` updated (Tools waits for a model,
  AI settings is live, Set up AI shown) 4/4; `web_shell.mjs` passes;
  all unit tests pass; web and desktop typecheck.

Scenarios run: synthetic two-note vault (OPFS) on desktop 1440×900 and phone
412×915, light and dark. Firefox not run locally.

## Screenshots

`ai-chat/before-*` (the disconnected workspace of #158) and
`ai-chat/after-*`: Settings → AI, the dock, a proposed change, the applied
change with Undo, and the phone chat, light and dark.
